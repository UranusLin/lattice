# AI prompts

This project was built with Claude Code. One session designed the system with the author, wrote the spec and plan, and coordinated coding agents; each agent got one of the prompts in `prompts/`, in the order shown by the file numbers. Follow-up prompts went to the agent that did the earlier task.

- `prompts/01` is the feasibility spike that decided whether on-chain ML-DSA verification was possible on Hedera.
- `prompts/10` is an independent review; `11` to `15` are the fixes it led to.
- Local paths are shortened (`~`, `<scratch>`). Nothing else is edited.

The design itself is in `docs/specs/`, the plan in `docs/plans/`.
