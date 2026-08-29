// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../SovereignAgent.sol";

/**
 * @title RejectEther
 * @notice Helper test contract that unconditionally rejects incoming native transfers.
 */
contract RejectEther {
    receive() external payable {
        revert("RejectEther: rejecting native transfer");
    }
}

/**
 * @title ReentrancyAttacker
 * @notice Helper test contract that attempts to re-enter SovereignAgent functions on receiving Ether.
 */
contract ReentrancyAttacker {
    SovereignAgent public target;
    string public targetPrId;
    bool public attackOnReceive;
    bytes public lastError;

    enum AttackMode { None, ReleaseBounty, InvestSurplus, PostBounty }
    AttackMode public mode;

    constructor(address payable _target) {
        target = SovereignAgent(_target);
    }

    function configureAttack(AttackMode _mode, string memory _prId) external {
        mode = _mode;
        targetPrId = _prId;
        attackOnReceive = true;
    }

    receive() external payable {
        if (attackOnReceive) {
            attackOnReceive = false;
            if (mode == AttackMode.ReleaseBounty) {
                target.releaseBounty(targetPrId, payable(address(this)));
            } else if (mode == AttackMode.InvestSurplus) {
                target.investSurplus(payable(address(this)));
            } else if (mode == AttackMode.PostBounty) {
                target.postBounty("reentrancy-pr", 1 ether);
            }
        }
    }
}
