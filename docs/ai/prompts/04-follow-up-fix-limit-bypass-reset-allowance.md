# follow-up: Fix limit bypass, reset allowance

Sent 2026-12-05T04:42:43.348Z to a Claude coding agent (model: Opus).

---

Follow-up fixes on the Vault (your work is committed; make these as new uncommitted changes, same rules as before).

1. Limit bypass (your concern 1): for token→HBAR trades in `rebalance`, charge the limits with the ACTUAL HBAR received (balance delta after the swap), not `minOut`. Pre-check with `minOut` as a cheap early revert is fine, but after the swap revert `OverTradeLimit(received, max)` if `received > maxPerTrade` and `OverDailyLimit(used + received, limit)` if it breaks the daily limit, and record `received` in the daily usage. HBAR-in trades keep using `amountIn`. Add tests: `minOut = 1` with a large token amount must revert; a trade whose actual output is within limits passes and consumes `received`.
2. After a token-in swap, if the router left any allowance, reset it to 0 (`approve(router, 0)`); test with a mock mode that spends less than approved.
3. HBAR-in: switch to the documented form `router.multicall{value: amountIn}([exactInput(...), refundETH()])` so any unspent HBAR comes back to the vault; update the mock and tests accordingly.
4. Add a short `contracts/README.md`: what the vault does, the unit rule (tinybars), the list of errors/events, how to run tests, and "forge-std v1.17.0, commit 15b2df92a05d4d2f76a06653872fefb287e0e01c, MIT/Apache-2.0".

Run `forge fmt`, `forge build --sizes`, `forge test`. Report: status, test count, Vault runtime size.
