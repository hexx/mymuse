# Pin Pi Durable to 1.9.1

`agents@0.36.0` declares `@earendil-works/pi-durable@~1.9.0` as a peer, but the latest release is 1.10.0, so installing latest fails with `ERESOLVE`. We pin the four Pi packages to `1.9.1` and let `agents` choose its own compatible minor.

Pi Durable is explicit that minors change storage formats: a conversation written by a newer minor cannot be read by an older one. Since the same code runs across deploys — and the crash test opens the storage format through the Node SQLite binding — a version skew is a data-corruption risk, not just a type error. One pinned version everywhere is worth more than the newest features.

## Consequences

- Upgrading `agents` and the Pi packages is one atomic change, verified by opening an existing SQLite session file.
- We roll forward on a bad deploy, never back. A deploy that writes a newer format must be fixed in place.
