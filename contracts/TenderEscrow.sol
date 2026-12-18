// SPDX-License-Identifier: MIT
pragma solidity 0.8.31;

/// @notice One sealed-bid procurement with fixed terms and pull-based settlement.
contract TenderEscrow {
    enum Stage { Bidding, Reveal, Award, Funding, Delivery, Review, Dispute, Settled }
    enum Outcome { None, NoValidBids, FundingExpired, SupplierCredited, BuyerRefunded }

    struct Terms {
        uint64 commitDeadline;
        uint64 revealDeadline;
        uint64 fundingDeadline;
        uint64 deliveryDuration;
        uint64 reviewDuration;
        uint64 arbitrationDuration;
    }

    struct Bid {
        bytes32 commitment;
        uint256 order;
        uint256 amount;
    }

    error InvalidTerms();
    error InvalidBid();
    error InvalidEvidence();
    error WrongStage();
    error Unauthorized();
    error IncorrectDeposit();
    error DeadlineNotReached();
    error NoCredit();
    error TransferFailed();

    event BidCommitted(address indexed supplier, bytes32 commitment);
    event BidRevealed(address indexed supplier, uint256 amount);
    event AwardFinalized(address indexed supplier, uint256 amount);
    event EscrowFunded(uint256 amount, uint256 deliveryDeadline);
    event DeliveryRecorded(bytes32 indexed evidence, uint256 reviewDeadline);
    event DisputeOpened(bytes32 indexed evidence, uint256 arbitrationDeadline);
    event Settled(Outcome outcome, address indexed beneficiary, uint256 amount);
    event CreditWithdrawn(address indexed beneficiary, uint256 amount);

    uint256 public constant MAX_SUPPLIERS = 50;

    address public immutable buyer;
    address public immutable arbiter;
    bytes32 public immutable specificationHash;
    Terms public terms;
    address[] private suppliers;
    mapping(address => bool) public invited;
    mapping(address => Bid) public bids;
    mapping(address => uint256) public credits;

    uint256 public commitCount;
    address private lowestSupplier;
    address public winner;
    uint256 public winningAmount;
    uint256 public escrowHeld;
    uint256 public deliveryDeadline;
    uint256 public reviewDeadline;
    uint256 public arbitrationDeadline;
    bytes32 public deliveryEvidence;
    bytes32 public disputeEvidence;
    Outcome public outcome;

    constructor(bytes32 specificationHash_, address arbiter_, address[] memory suppliers_, Terms memory terms_) {
        if (
            specificationHash_ == bytes32(0) || arbiter_ == address(0) || arbiter_ == msg.sender
                || suppliers_.length == 0 || suppliers_.length > MAX_SUPPLIERS
                || terms_.commitDeadline <= block.timestamp || terms_.revealDeadline <= terms_.commitDeadline
                || terms_.fundingDeadline <= terms_.revealDeadline || terms_.deliveryDuration == 0
                || terms_.reviewDuration == 0 || terms_.arbitrationDuration == 0
        ) revert InvalidTerms();

        buyer = msg.sender;
        arbiter = arbiter_;
        specificationHash = specificationHash_;
        terms = terms_;
        for (uint256 i; i < suppliers_.length; ++i) {
            address supplier = suppliers_[i];
            if (supplier == address(0) || supplier == buyer || supplier == arbiter || invited[supplier]) {
                revert InvalidTerms();
            }
            invited[supplier] = true;
        }
        suppliers = suppliers_;
    }

    function getSuppliers() external view returns (address[] memory) {
        return suppliers;
    }

    function stage() public view returns (Stage) {
        if (outcome != Outcome.None) return Stage.Settled;
        if (arbitrationDeadline != 0) return Stage.Dispute;
        if (reviewDeadline != 0) return Stage.Review;
        if (deliveryDeadline != 0) return Stage.Delivery;
        if (winner != address(0)) return Stage.Funding;
        if (block.timestamp >= terms.revealDeadline) return Stage.Award;
        if (block.timestamp >= terms.commitDeadline) return Stage.Reveal;
        return Stage.Bidding;
    }

    function commitmentFor(address supplier, uint256 amount, bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), supplier, amount, salt));
    }

    function commitBid(bytes32 commitment) external {
        if (!invited[msg.sender]) revert Unauthorized();
        if (stage() != Stage.Bidding) revert WrongStage();
        if (commitment == bytes32(0) || bids[msg.sender].order != 0) revert InvalidBid();

        bids[msg.sender] = Bid(commitment, ++commitCount, 0);
        emit BidCommitted(msg.sender, commitment);
    }

    function revealBid(uint256 amount, bytes32 salt) external {
        if (!invited[msg.sender]) revert Unauthorized();
        if (stage() != Stage.Reveal) revert WrongStage();

        Bid storage bid = bids[msg.sender];
        if (amount == 0 || bid.amount != 0 || bid.commitment != commitmentFor(msg.sender, amount, salt)) {
            revert InvalidBid();
        }
        bid.amount = amount;

        Bid storage lowest = bids[lowestSupplier];
        if (lowestSupplier == address(0) || amount < lowest.amount || (amount == lowest.amount && bid.order < lowest.order)) {
            lowestSupplier = msg.sender;
        }
        emit BidRevealed(msg.sender, amount);
    }

    function finalizeAward() external {
        if (stage() != Stage.Award) revert WrongStage();
        if (lowestSupplier == address(0)) {
            settle(Outcome.NoValidBids, address(0));
        } else if (block.timestamp >= terms.fundingDeadline) {
            settle(Outcome.FundingExpired, address(0));
        } else {
            winner = lowestSupplier;
            winningAmount = bids[lowestSupplier].amount;
            emit AwardFinalized(winner, winningAmount);
        }
    }

    function fund() external payable {
        if (msg.sender != buyer) revert Unauthorized();
        if (stage() != Stage.Funding || block.timestamp >= terms.fundingDeadline) revert WrongStage();
        if (msg.value != winningAmount) revert IncorrectDeposit();

        escrowHeld = msg.value;
        deliveryDeadline = block.timestamp + terms.deliveryDuration;
        emit EscrowFunded(msg.value, deliveryDeadline);
    }

    function recordDelivery(bytes32 evidence) external {
        if (msg.sender != winner) revert Unauthorized();
        if (stage() != Stage.Delivery || block.timestamp >= deliveryDeadline) revert WrongStage();
        if (evidence == bytes32(0)) revert InvalidEvidence();

        deliveryEvidence = evidence;
        reviewDeadline = block.timestamp + terms.reviewDuration;
        emit DeliveryRecorded(evidence, reviewDeadline);
    }

    function acceptDelivery() external {
        if (msg.sender != buyer) revert Unauthorized();
        if (stage() != Stage.Review || block.timestamp >= reviewDeadline) revert WrongStage();
        settle(Outcome.SupplierCredited, winner);
    }

    function openDispute(bytes32 evidence) external {
        if (msg.sender != buyer) revert Unauthorized();
        if (stage() != Stage.Review || block.timestamp >= reviewDeadline) revert WrongStage();
        if (evidence == bytes32(0)) revert InvalidEvidence();

        disputeEvidence = evidence;
        arbitrationDeadline = block.timestamp + terms.arbitrationDuration;
        emit DisputeOpened(evidence, arbitrationDeadline);
    }

    function resolveDispute(bool paySupplier) external {
        if (msg.sender != arbiter) revert Unauthorized();
        if (stage() != Stage.Dispute || block.timestamp >= arbitrationDeadline) revert WrongStage();
        if (paySupplier) settle(Outcome.SupplierCredited, winner);
        else settle(Outcome.BuyerRefunded, buyer);
    }

    function settleExpired() external {
        Stage current = stage();
        if (current == Stage.Funding && block.timestamp >= terms.fundingDeadline) {
            settle(Outcome.FundingExpired, address(0));
        } else if (
            (current == Stage.Delivery && block.timestamp >= deliveryDeadline)
                || (current == Stage.Dispute && block.timestamp >= arbitrationDeadline)
        ) {
            settle(Outcome.BuyerRefunded, buyer);
        } else if (current == Stage.Review && block.timestamp >= reviewDeadline) {
            settle(Outcome.SupplierCredited, winner);
        } else {
            revert DeadlineNotReached();
        }
    }

    function withdraw() external {
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NoCredit();

        credits[msg.sender] = 0;
        (bool success,) = payable(msg.sender).call{value: amount}("");
        if (!success) revert TransferFailed();
        emit CreditWithdrawn(msg.sender, amount);
    }

    function settle(Outcome result, address beneficiary) private {
        uint256 amount = escrowHeld;
        outcome = result;
        escrowHeld = 0;
        if (amount != 0) credits[beneficiary] += amount;
        emit Settled(result, beneficiary, amount);
    }
}
