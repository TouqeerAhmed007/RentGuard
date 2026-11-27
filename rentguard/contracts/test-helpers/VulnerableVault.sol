// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// OWNER: Noor. DELIBERATELY VULNERABLE. Test-only contrast for scenario S1.
// Never deployed by scripts/deploy.ts. Same pull-payment idea as DepositVault
// but it sends ETH BEFORE zeroing the balance and has no nonReentrant guard,
// so AttackerTenant can withdraw its credit many times. The test shows the
// drain here and the same attack failing on the real DepositVault, which is
// why checks-effects-interactions and ReentrancyGuard are both needed.

contract VulnerableVault {
    mapping(address => uint256) public balanceOf;

    /// Credit `account` with the ETH sent (stands in for lock + settle).
    function credit(address account) external payable {
        balanceOf[account] += msg.value;
    }

    function withdraw() external {
        uint256 amount = balanceOf[msg.sender];
        require(amount > 0, "nothing to withdraw");
        (bool ok, ) = msg.sender.call{value: amount}(""); // interaction first: the bug
        require(ok, "transfer failed");
        balanceOf[msg.sender] = 0;                         // effect last: too late
    }

    /// Unused; present so AttackerTenant can be pointed at this contract.
    function settle(uint256, uint256, uint256) external pure {
        revert("not supported");
    }
}
