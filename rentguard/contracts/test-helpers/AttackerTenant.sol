// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// OWNER: Noor. Malicious tenant used by test/attacks.test.ts (scenarios S1, S7).
// It is the tenant of a real lease: it funds through the registry like any
// tenant, then tries to abuse the vault when ETH is sent back to it.
//
// Modes for receive():
//   Reenter      call vault.withdraw() again, up to maxReentries times (S1)
//   Reject       revert, refusing the ETH (griefing / stuck-payment case)
//   CallSettle   call vault.settle() to move escrow of another lease (S7)
//   Idle         accept the ETH and do nothing

interface IRegistryForAttacker {
    function acceptAndFund(uint256 leaseId) external payable;
}

interface IVaultForAttacker {
    function withdraw() external;
    function settle(uint256 leaseId, uint256 toLandlord, uint256 toTenant) external;
}

contract AttackerTenant {
    enum Mode { Reenter, Reject, CallSettle, Idle }

    IRegistryForAttacker public immutable registry;
    IVaultForAttacker public immutable vault;

    Mode public mode;
    uint256 public maxReentries = 5;
    uint256 public targetLeaseId;   // lease the CallSettle mode tries to settle
    uint256 public settleAmount;

    uint256 public receiveCount;    // how many times ETH arrived
    uint256 public reentryAttempts; // how many times receive() tried to re-enter
    uint256 public reentrySuccesses;// how many of those re-entries went through
    uint256 public totalReceived;

    constructor(address registry_, address vault_) {
        registry = IRegistryForAttacker(registry_);
        vault = IVaultForAttacker(vault_);
    }

    function setMode(Mode m) external { mode = m; }
    function setMaxReentries(uint256 n) external { maxReentries = n; }
    function setSettleTarget(uint256 leaseId, uint256 amount) external {
        targetLeaseId = leaseId;
        settleAmount = amount;
    }

    /// Fund a lease where this contract is the tenant.
    function fund(uint256 leaseId) external payable {
        registry.acceptAndFund{value: msg.value}(leaseId);
    }

    /// Start the attack: pull the credited balance.
    function attack() external {
        vault.withdraw();
    }

    receive() external payable {
        receiveCount++;
        totalReceived += msg.value;

        if (mode == Mode.Reject) revert("attacker rejects ETH");

        if (mode == Mode.Reenter && reentryAttempts < maxReentries) {
            reentryAttempts++;
            // Low-level call so a blocked re-entry is recorded instead of
            // bubbling up; a vulnerable vault lets it succeed recursively.
            (bool ok, ) = address(vault).call(abi.encodeCall(IVaultForAttacker.withdraw, ()));
            if (ok) reentrySuccesses++;
        }

        if (mode == Mode.CallSettle) {
            (bool ok, ) = address(vault).call(
                abi.encodeCall(IVaultForAttacker.settle, (targetLeaseId, 0, settleAmount))
            );
            if (ok) reentrySuccesses++;
        }
    }
}
