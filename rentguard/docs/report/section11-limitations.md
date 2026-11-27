# 11. Limitations and future work

*Compiled by Kumail from sections 5, 7 and 9.*

| Limitation | Why it remains | Future work |
|---|---|---|
| The arbiter is a trusted human | The contracts limit what an arbiter can do (never a party, landlord share ≤ claim, shares sum to the deposit, deadline and reassignment) but cannot judge whether a ruling is fair | Staked or DAO-selected arbiters, an appeal round |
| The admin chooses arbiters | A single admin key registers arbiters, so it is a centralization point, although it cannot rule or move funds | Arbiter registry controlled by a multisig or governance vote |
| A pause delays settlement | While the registry is paused, deadlines are extended and timeouts cannot fire, so escrowed deposits wait until unpause (credited balances can always be withdrawn) | Time-limited pauses that expire automatically |
| Deposits are in ETH | The deposit's value moves with the ETH price during the lease | Stablecoin (ERC-20) deposits |
| Contracts are not upgradeable | Fixing a bug means redeploying and migrating open leases; in return, nobody can change the rules of a running lease | A migration path, or an upgradeable proxy behind a timelock |
| Off-chain availability | If an evidence file is lost from IPFS, the on-chain hash still proves what it was, but someone must still hold a copy to show it | Pinning on several services, Filecoin storage deals |
| Lost decryption key | The lease PDF is encrypted in the browser; a party who loses the key can prove which file existed but cannot read it | Key escrow or threshold encryption between landlord, tenant and arbiter |
| Block timestamps | Deadlines are checked against `block.timestamp`, which on Ethereum advances in 12-second slots, so a deadline can effectively be off by up to one block. That is negligible for day-length windows | None needed at this scale |
| Testing | Contracts and data layers are covered by automated tests; the pages were checked by hand rather than by end-to-end tests | Browser end-to-end tests (e.g. Playwright with a local chain) |
