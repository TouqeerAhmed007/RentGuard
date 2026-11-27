// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Agreed interface. OWNER of the implementation: Noor.
// lock() records landlord and tenant so settle() can only ever credit the two
// real parties of that lease, whoever calls it.
interface IDepositVault {
    function lock(uint256 leaseId, address landlord, address tenant) external payable;
    /// @dev Must revert unless toLandlord + toTenant == escrow of leaseId, and
    ///      unless msg.sender holds REGISTRY_CALLER_ROLE on the vault.
    function settle(uint256 leaseId, uint256 toLandlord, uint256 toTenant) external;
    function withdraw() external;
    function balanceOf(address account) external view returns (uint256);
    function escrowOf(uint256 leaseId) external view returns (uint256);
}
