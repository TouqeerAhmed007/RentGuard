// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Test double for Noor's DepositVault, honouring the agreed IDepositVault rules:
// only whitelisted callers may settle, and shares must sum to the escrow.
import {IDepositVault} from "../shared/interfaces/IDepositVault.sol";

contract MockDepositVault is IDepositVault {
    address public immutable owner;
    mapping(address => bool) public isCaller;
    mapping(uint256 => uint256) public override escrowOf;
    mapping(uint256 => address[2]) public parties;
    mapping(address => uint256) public override balanceOf;

    error NotCaller();
    error BadSplit();

    constructor() { owner = msg.sender; }

    function setCaller(address c, bool ok) external {
        require(msg.sender == owner, "owner");
        isCaller[c] = ok;
    }

    function lock(uint256 leaseId, address landlord, address tenant) external payable {
        escrowOf[leaseId] += msg.value;
        parties[leaseId] = [landlord, tenant];
    }

    function settle(uint256 leaseId, uint256 toLandlord, uint256 toTenant) external {
        if (!isCaller[msg.sender]) revert NotCaller();
        if (toLandlord + toTenant != escrowOf[leaseId] || escrowOf[leaseId] == 0) revert BadSplit();
        escrowOf[leaseId] = 0;
        balanceOf[parties[leaseId][0]] += toLandlord;
        balanceOf[parties[leaseId][1]] += toTenant;
    }

    function withdraw() external {
        uint256 amt = balanceOf[msg.sender];
        balanceOf[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amt}("");
        require(ok, "send");
    }
}
