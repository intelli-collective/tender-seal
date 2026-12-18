// SPDX-License-Identifier: MIT
pragma solidity 0.8.31;

import {TenderEscrow} from "../contracts/TenderEscrow.sol";

interface Vm {
    function warp(uint256 time) external;
    function prank(address caller) external;
    function deal(address account, uint256 balance) external;
    function expectRevert(bytes4 selector) external;
}

contract TenderEscrowTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant BUYER = address(0x100);
    address private constant ARBITER = address(0x200);
    address private constant FIRST = address(0x301);
    address private constant SECOND = address(0x302);
    address private constant THIRD = address(0x303);
    bytes32 private constant SALT = keccak256("test salt");
    bytes32 private constant EVIDENCE = keccak256("sample note");

    TenderEscrow private tender;
    uint64 private commitDeadline;
    uint64 private revealDeadline;
    uint64 private fundingDeadline;

    function setUp() public {
        commitDeadline = uint64(block.timestamp + 1 days);
        revealDeadline = commitDeadline + 1 days;
        fundingDeadline = revealDeadline + 1 days;
        address[] memory suppliers = new address[](3);
        suppliers[0] = FIRST;
        suppliers[1] = SECOND;
        suppliers[2] = THIRD;
        vm.deal(BUYER, 1 ether);
        vm.prank(BUYER);
        tender = new TenderEscrow(
            keccak256("30 jerseys"), ARBITER, suppliers,
            TenderEscrow.Terms(commitDeadline, revealDeadline, fundingDeadline, 3 days, 2 days, 7 days)
        );
    }

    function testLowestQuoteDeliveryAndWithdrawal() public {
        awardJerseyOrder();
        require(tender.winner() == SECOND && tender.winningAmount() == 0.08 ether, "incorrect award");

        vm.prank(FIRST);
        vm.expectRevert(TenderEscrow.Unauthorized.selector);
        tender.fund();

        vm.prank(BUYER);
        vm.expectRevert(TenderEscrow.IncorrectDeposit.selector);
        tender.fund{value: 0.09 ether}();

        fundAndDeliver();
        vm.prank(BUYER);
        tender.acceptDelivery();
        require(tender.escrowHeld() == 0 && tender.credits(SECOND) == 0.08 ether, "incorrect settlement");

        uint256 balance = SECOND.balance;
        vm.prank(SECOND);
        tender.withdraw();
        require(SECOND.balance == balance + 0.08 ether && tender.credits(SECOND) == 0, "incorrect withdrawal");

        vm.prank(SECOND);
        vm.expectRevert(TenderEscrow.NoCredit.selector);
        tender.withdraw();
    }

    function testTieUsesCommitOrderEvenWhenRevealedLast() public {
        commit(FIRST, 0.08 ether);
        commit(SECOND, 0.08 ether);
        vm.warp(commitDeadline);
        reveal(SECOND, 0.08 ether);
        reveal(FIRST, 0.08 ether);
        vm.warp(revealDeadline);
        tender.finalizeAward();
        require(tender.winner() == FIRST, "later commitment won");
    }

    function testCommitAndRevealBoundaries() public {
        commit(FIRST, 0.1 ether);

        vm.prank(FIRST);
        vm.expectRevert(TenderEscrow.WrongStage.selector);
        tender.revealBid(0.1 ether, SALT);

        vm.warp(commitDeadline);
        vm.prank(SECOND);
        vm.expectRevert(TenderEscrow.WrongStage.selector);
        tender.commitBid(SALT);

        vm.prank(FIRST);
        vm.expectRevert(TenderEscrow.InvalidBid.selector);
        tender.revealBid(0.09 ether, SALT);

        vm.warp(revealDeadline);
        vm.prank(FIRST);
        vm.expectRevert(TenderEscrow.WrongStage.selector);
        tender.revealBid(0.1 ether, SALT);

        tender.finalizeAward();
        require(tender.outcome() == TenderEscrow.Outcome.NoValidBids, "invalid bid awarded");
    }

    function testDisputeRefundAndWithdrawal() public {
        awardJerseyOrder();
        fundAndDeliver();
        dispute();

        vm.prank(SECOND);
        vm.expectRevert(TenderEscrow.Unauthorized.selector);
        tender.resolveDispute(true);

        vm.prank(ARBITER);
        tender.resolveDispute(false);
        require(tender.outcome() == TenderEscrow.Outcome.BuyerRefunded, "wrong ruling");
        require(tender.credits(BUYER) == 0.08 ether, "incorrect refund");
        vm.prank(BUYER);
        tender.withdraw();
        require(BUYER.balance == 1 ether, "refund not paid");
    }

    function testArbiterCanCreditSupplier() public {
        awardJerseyOrder();
        fundAndDeliver();
        dispute();

        vm.prank(ARBITER);
        tender.resolveDispute(true);
        require(tender.credits(SECOND) == 0.08 ether, "supplier not credited");
    }

    function testExpiredArbitrationRefundsBuyerAtDeadline() public {
        awardJerseyOrder();
        fundAndDeliver();
        dispute();

        vm.warp(tender.arbitrationDeadline());
        vm.prank(ARBITER);
        vm.expectRevert(TenderEscrow.WrongStage.selector);
        tender.resolveDispute(true);

        tender.settleExpired();
        require(tender.credits(BUYER) == 0.08 ether, "buyer not credited");
    }

    function testExpiredFundingClosesWithoutCredit() public {
        awardJerseyOrder();
        vm.warp(fundingDeadline);
        tender.settleExpired();
        require(tender.outcome() == TenderEscrow.Outcome.FundingExpired, "funding still open");
        require(tender.credits(BUYER) == 0, "unexpected credit");
    }

    function testExpiredDeliveryRefundsBuyer() public {
        awardJerseyOrder();
        vm.prank(BUYER);
        tender.fund{value: 0.08 ether}();
        vm.warp(tender.deliveryDeadline());
        tender.settleExpired();
        require(tender.credits(BUYER) == 0.08 ether, "buyer not credited");
    }

    function testExpiredReviewCreditsSupplier() public {
        awardJerseyOrder();
        fundAndDeliver();
        vm.warp(tender.reviewDeadline());
        tender.settleExpired();
        require(tender.credits(SECOND) == 0.08 ether, "supplier not credited");
    }

    function commit(address supplier, uint256 amount) private {
        bytes32 hash = tender.commitmentFor(supplier, amount, SALT);
        vm.prank(supplier);
        tender.commitBid(hash);
    }

    function reveal(address supplier, uint256 amount) private {
        vm.prank(supplier);
        tender.revealBid(amount, SALT);
    }

    function awardJerseyOrder() private {
        commit(FIRST, 0.1 ether);
        commit(SECOND, 0.08 ether);
        commit(THIRD, 0.09 ether);
        vm.warp(commitDeadline);
        reveal(FIRST, 0.1 ether);
        reveal(SECOND, 0.08 ether);
        reveal(THIRD, 0.09 ether);
        vm.warp(revealDeadline);
        tender.finalizeAward();
    }

    function fundAndDeliver() private {
        vm.prank(BUYER);
        tender.fund{value: 0.08 ether}();
        vm.prank(SECOND);
        tender.recordDelivery(EVIDENCE);
    }

    function dispute() private {
        vm.prank(BUYER);
        tender.openDispute(EVIDENCE);
    }
}
