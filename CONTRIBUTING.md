# Contributing

mincio is built for one team of up to 10 people. [SPEC.md](SPEC.md) and the files it links are the only source of truth: they list what mincio does and what it deliberately does not.

- **Bug reports are welcome.** Use the bug template and say how to reproduce it.
- **Pull requests only for an existing requirement ID** in SPEC.md (`PG-3`, `DB-5`, …), one ID per PR. Write the tests from the ID's checks first, and name each test with the ID.
- **Changes to the spec** (new features, new requirements) are discussed in an issue before any code. Features outside SPEC.md (permissions, sign-up, CSV, …) are declined.
- Run `npm run check` before you push. New dependencies need a sentence on why.
- Not what you need? Forks are welcome. mincio is licensed under AGPL-3.0.
