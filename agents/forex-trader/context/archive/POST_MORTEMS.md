# Archived Post-Mortems — Trade Journal

Moved out of TRADE_JOURNAL.md on 2026-07-14 to keep the in-prompt journal lean (files in context/archive/ are NOT loaded into the system prompt). The corrections below remain the authoritative record — do not cite the invalidated claims without them.

## 📌 POST-MORTEM — 2026-07-02 NFP Day (-$78.84)

**What went right:** Called NFP blackout pre-release. Called Scenario B (weak jobs → USD down) correctly. Cut the weakest trade (EUR) first. Managed Gold to breakeven instead of a loss.

**What went wrong — the real lessons from the broker ledger:**
1. **Late/chase entries.** All three opened 16:00 UTC — 3.5hr after the NFP spike (12:30) and 2hr after the momentum peak (14:15). The move was already faded. Post-news trades must be taken in the first ~2hr window or not at all.
2. **Sizing was inverted vs conviction.** Gold (my highest read, 4/5) got the SMALLEST size (0.03 lot). EUR (my lowest, 2.5/5) and GBP got 10× more (0.30 lot). The oversized low-conviction trades did all the damage (-$64.80 + -$14.40); the correctly-small high-conviction trade survived (+$0.36). Backwards. Size UP on conviction, not down.
3. **No take-profit on 2 of 3.** GBP and EUR had no TP ("--"). Only Gold had a target (4200). No target = no plan for the win, only the loss.
4. **Held through the exit signal.** Both GBP and Gold tagged their targets with a wick and printed a bearish rejection candle (~13:45–14:15) — the strategy's reversal signal — but no partial was taken and no stop moved to breakeven. Account round-tripped from ~+$70 to -$79.
5. **The winner was the well-managed one.** Gold survived precisely because it was small enough to hold without stress and had a defined target. Discipline, not the read, was the difference.

**One-line takeaway:** The reads were right; the entries were late, the sizing was inverted, and the exits didn't exist. All three are mechanical, fixable problems — see the new watch/management rules above.

**Correction (2026-07-13):** Trade #6 (2026-07-10, logged below) was originally recorded as a 0/5-confluence checklist violation, which — combined with this session's Gold trade — supported a "discipline = survival" reading of the strategy's results so far. Trade #6 has since been corrected: it was actually a 3/5, agent-recommended, checklist-followed trade that still lost money. Discipline and checklist adherence are necessary but not sufficient on their own — see the corrected 2026-07-10 post-mortem below for the full picture.

---

## 📌 POST-MORTEM — 2026-07-10 Pattern Review (Losing Streak)

**Trades 1, 3, 5, 6 are all losses. The pattern is identical every time:**

| Common Thread | Detail |
|---|---|
| Checklist skipped | Trades #1 and #6 have a 0/5 confluence score — the strategy's minimum requirement was not met |
| No stop or TP at entry | Trades #3, #5, #6 had no take-profit. Trade #6 had no stop. |
| Emotional trigger | Entries are happening without a zone, without a rejection candle, driven by feel not structure |
| Session timing ignored | Trade #6 entered on a Friday — end-of-week book-closing selling is predictable and unavoidable |

**The strategy is not broken. The checklist is being bypassed. That is the entire problem.**

The ONE trade that was correct (#4 Gold, 4/5 confluence) survived. The correlation is 100%: checklist followed = survived. Checklist skipped = loss. No exceptions in the data.

**Correction (2026-07-13) — this post-mortem's "checklist followed = survived, 100% correlation" claim is INVALIDATED.** Trade #6 was re-verified against the broker record: it was entered at 1.3412 (not 1.34337), scored 3/5 confluence (not 0/5, the strategy's own stated minimum), and was the agent's own green-lit recommendation — not an emotional, checklist-skipped entry as the "Common Thread" table above claims. It lost -15.5 pips (not -37.2), and the actual gate that failed was R:R to T1 of only 1:1.1 — well below the strategy's 1:2 hard-block minimum — which was waved through in prose ("acceptable given zone quality") instead of enforced by code. The corrected record: rules can be followed and the trade can still lose; the real failure here was an unenforced R:R gate plus a context-loss bug (`MAX_HISTORY_TURNS` trimming erased the agent's own recommendation from context before it evaluated the outcome, causing it to misjudge and mislog the trade two hours later). Full corrected trade #6 record is in the Trade Log below. See `docs/forex-reliability-plan.md` for the complete forensics and the fix plan.
