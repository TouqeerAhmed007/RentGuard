# 8. Frontend and integration

The DApp is React + Vite with ethers v6 and MetaMask. Users sign every transaction in their wallet, and private keys never reach the app.

**Wallet and network.** `WalletProvider` connects through `eth_requestAccounts` and listens for account and chain changes. If the wallet is on another chain, it blocks every page and offers a one-click switch, adding the network to MetaMask when it is missing. Chain ID and contract addresses come from `contracts.json`, which the deploy script writes.

**Role-aware routing.** After connecting, the app reads `hasRole(ADMIN_ROLE)` and `hasRole(ARBITER_ROLE)` from DisputeResolver and only then routes the user, so the menu never flashes the wrong role. Landlord and tenant are per-lease roles, so every wallet sees the lease pages, and each action button is enabled only for the right party in the right state. `RequireRole` guards the Arbiter and Admin pages. The contracts still enforce every rule on their own, and the UI only hides options.

**Arbiter panel.** It lists open disputes assigned to the connected arbiter using `ArbiterAssigned` logs plus `getDispute`, with a countdown to the arbitration deadline. The evidence viewer shows each file with its integrity badge and warns when evidence changed after the dispute opened. A split slider caps the landlord share at the claimed amount and always shows both shares, which add up to the deposit. The ruling needs an explicit confirmation.

**Admin panel.** It registers and removes arbiters, pauses and unpauses each contract, and lists open disputes. The Reassign button only works on stalled disputes. The panel tells the admin that they cannot choose an arbiter or rule, which matches the on-chain limits from scenario S8.

**Transaction feedback.** `runTx` reports pending, confirmed with an explorer link on Sepolia, or failed. Reverts are decoded against the ABIs of all three contracts, so users see `NotAssignedArbiter` or `ShareExceedsClaim` instead of raw hex. For the demo's representative security failure, an arbiter who is not assigned to a dispute gets a clear `NotAssignedArbiter` error, and a swapped file shows the red Tampered badge.

**Testing.** Unit tests cover hashing, CID validation, gateway fallback, the size cap, encryption and the slider maths. An integration test runs the same helpers against a local Hardhat node, and a browser run drove the arbiter and admin panels end to end through a real ruling.
