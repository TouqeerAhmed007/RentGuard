// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// OWNER: Noor. Holds every wei of escrowed deposit for RentGuard.
//
// Role in the system
//   LeaseRegistry   -> lock()   when the tenant funds a lease (W2)
//   LeaseRegistry   -> settle() on full release, accepted claim, timeout refund (W4, W6, W8)
//   DisputeResolver -> settle() when the arbiter rules a split (W7)
//   landlord/tenant -> withdraw() to pull their credited balance (W9)
//
// The vault never decides who is right. It only enforces money rules:
//   * only REGISTRY_CALLER_ROLE contracts may lock or settle            (S7)
//   * settle can only credit the two parties recorded at lock time
//   * shares must add up exactly to the escrow                          (second line behind S4)
//   * escrow is zeroed before crediting; a lease settles once           (S6)
//   * withdraw zeroes the balance before sending, under nonReentrant    (S1)
//   * pause blocks new deposits only; settle and withdraw stay open     (S8)
//   * the caller list can be frozen after deployment                    (S8)
//
// Optimizations versus contracts/baseline/DepositVault.sol
//   O1 struct packing      landlord (20 bytes) + amount (uint96) share one slot
//   O3 custom errors       instead of require strings
//   O4 events only         no on-chain withdrawal history array
//   O5 cached reads        escrow loaded into memory once in settle()

import {RentGuardRoles} from "../shared/RentGuardRoles.sol";
import {IDepositVault} from "../shared/interfaces/IDepositVault.sol";

contract DepositVault is RentGuardRoles, IDepositVault {
    // O1: 2 slots per lease instead of 4.
    // settle() clears slot 0 (landlord + amount) completely so it earns the
    // storage refund for zeroing a slot; slot 1 (tenant) is kept as the
    // "this lease id was used" marker that blocks a second lock().
    struct Escrow {
        address landlord; // slot 0
        uint96 amount;    // slot 0 (uint96 holds ~79 billion ETH; lock() bounds it)
        address tenant;   // slot 1
    }

    mapping(uint256 => Escrow) private _escrows;
    mapping(address => uint256) public override balanceOf;

    /// Once true, REGISTRY_CALLER_ROLE can no longer be granted or revoked,
    /// so a stolen admin key cannot whitelist itself to call settle().
    bool public callersFrozen;

    error InvalidAmount();
    error InvalidParties();
    error AlreadyLocked();
    error NothingEscrowed();
    error BadSplit();
    error NothingToWithdraw();
    error TransferFailed();
    error CallersFrozen();

    event Locked(uint256 indexed leaseId, address indexed landlord, address indexed tenant, uint256 amount);
    event Settled(uint256 indexed leaseId, address indexed by, uint256 toLandlord, uint256 toTenant);
    event Withdrawn(address indexed account, uint256 amount);
    event CallerListFrozen(address indexed by);

    constructor(address admin) RentGuardRoles(admin) {}

    // ------------------------------------------------------------ registry / resolver

    /// Escrow the tenant's deposit and record both parties. A lease id can be
    /// locked only once, ever, so a settled lease cannot be refilled and
    /// settled a second time.
    function lock(uint256 leaseId, address landlord, address tenant)
        external
        payable
        override
        onlyRole(REGISTRY_CALLER_ROLE)
        whenNotPaused
    {
        if (msg.value == 0 || msg.value > type(uint96).max) revert InvalidAmount();
        if (landlord == address(0) || tenant == address(0) || landlord == tenant) revert InvalidParties();
        Escrow storage e = _escrows[leaseId];
        if (e.tenant != address(0)) revert AlreadyLocked(); // tenant survives settle()

        e.landlord = landlord;
        e.amount = uint96(msg.value);
        e.tenant = tenant;
        emit Locked(leaseId, landlord, tenant, msg.value);
    }

    /// Move a lease's escrow into the two parties' withdrawable balances.
    /// Credits only; no ETH leaves here (pull payments).
    /// Not pausable on purpose: a pause must never trap funds that the
    /// registry or resolver has already decided to release.
    function settle(uint256 leaseId, uint256 toLandlord, uint256 toTenant)
        external
        override
        onlyRole(REGISTRY_CALLER_ROLE)
        nonReentrant
    {
        Escrow memory e = _escrows[leaseId]; // O5: one read of both slots
        if (e.amount == 0) revert NothingEscrowed();
        if (toLandlord + toTenant != e.amount) revert BadSplit();

        // Effects before anything else (S6). Zero the whole of slot 0, not just
        // the amount: a slot set to zero is refunded, a slot left non-zero is not.
        Escrow storage s = _escrows[leaseId];
        s.landlord = address(0);
        s.amount = 0;
        if (toLandlord != 0) balanceOf[e.landlord] += toLandlord;
        if (toTenant != 0) balanceOf[e.tenant] += toTenant;
        emit Settled(leaseId, msg.sender, toLandlord, toTenant);
    }

    // ------------------------------------------------------------ users

    /// Pull the caller's whole credited balance. Open while paused, so users
    /// can always recover money that has been credited to them.
    function withdraw() external override nonReentrant {
        uint256 amount = balanceOf[msg.sender];
        if (amount == 0) revert NothingToWithdraw();

        balanceOf[msg.sender] = 0; // CEI: zero before the external call (S1)
        emit Withdrawn(msg.sender, amount);

        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    // ------------------------------------------------------------ views

    function escrowOf(uint256 leaseId) external view override returns (uint256) {
        return _escrows[leaseId].amount;
    }

    /// Parties of a lease while its deposit is escrowed. After settle() the
    /// landlord field is cleared (see Escrow); the Locked event keeps the record.
    function partiesOf(uint256 leaseId) external view returns (address landlord, address tenant) {
        Escrow storage e = _escrows[leaseId];
        return (e.landlord, e.tenant);
    }

    // ------------------------------------------------------------ admin

    /// Called once by the deploy script after the registry and resolver are
    /// whitelisted. Irreversible.
    function freezeCallers() external onlyAdmin {
        callersFrozen = true;
        emit CallerListFrozen(msg.sender);
    }

    function _grantRole(bytes32 role, address account) internal override returns (bool) {
        if (role == REGISTRY_CALLER_ROLE && callersFrozen) revert CallersFrozen();
        return super._grantRole(role, account);
    }

    function _revokeRole(bytes32 role, address account) internal override returns (bool) {
        if (role == REGISTRY_CALLER_ROLE && callersFrozen) revert CallersFrozen();
        return super._revokeRole(role, account);
    }
}
