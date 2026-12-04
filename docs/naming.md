# Product name — options (open question)

Status: **not decided** (discussed on 2026-12-04, to be revisited). Current working names: repo `reels-maker`, product "Trip Pack".
`reels-maker` no longer fits: reels are only the second part, and the core is "give us the whole trip → get ready content".

## Criteria
- Short and clear in both Russian and English (Russian-speaking users, international platforms and stores).
- Describes the outcome ("ready posts from the trip"), not the technology.
- Not tied to a single format (carousels, reels, later stories).
- Decide whether to stay "travel-only": the same mechanics fit weddings, holidays, "year in review".

## Options

| Name | Meaning | Pros | Cons |
|---|---|---|---|
| **Unpack** ⭐ | "Unpack" the trip after coming home | Strong metaphor, works for any event, easy to say in Russian ("анпак") | Common word: domains and trademarks likely taken |
| **Tripdrop** | "Drop the whole trip" | Action is obvious, memorable, easy to say in Russian | Tied to travel |
| **PostTrip** | "After the trip" + "a post from the trip" | The double meaning hits the target | In lowercase reads as "po-strip" |
| **Afterglow** | The afterglow of a trip | Emotional, beautiful | Doesn't say what the product does |
| **Recapo** | From "recap" | Fits "Итоги поездки", universal | Sounds synthetic |
| **Tripcut** | Editing the trip | Short, clear | About video cutting; misses the photo culling |

Recommendation at discussion time: **Unpack** (e.g., «Unpack — разбери поездку за минуту»). Fallback: **Tripdrop** if an explicit travel link matters more.

## Before deciding
- Check 1–2 finalists: domains (.app/.com/.ru), App Store / Google Play names, trademarks (WIPO / Rospatent).

## Rename checklist (one commit, cheaper before code exists)
- [ ] GitHub repo rename (old URLs redirect) + local `origin`
- [ ] npm scope `@<name>/core` etc. instead of `@reels/...`
- [ ] Skills/agents `<name>-*` instead of `reels-*` (`.claude/skills`, `.claude/agents`, `.claude/CLAUDE.md`, `docs/ai-workflow.md`)
- [ ] Docs: README, roadmap, prd/planning/tasks headers, report-data.js title
- [ ] Claude memory (project decisions)
