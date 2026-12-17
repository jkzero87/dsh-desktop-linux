# dsh-runner

The Linux subprocess runner for DeepSeek Harness desktop (piece 4b). It implements the runner
contract documented in the upstream repository (`docs/runner-contract.md`): the Electron main
process launches this executable and exchanges length-prefixed JSON requests and responses over
stdio, spawning targets with the same semantics as the JS runner.

## Source and license

Vendored from [jkzero87/dsh-rs](https://github.com/jkzero87/dsh-rs) at commit `43bb2d9`
("piece 4b task 2: Rust runner passes the JS oracle"), MIT-licensed
(`LICENSE`, Copyright (c) 2026 Juan Camilo Bejarano Triana). The upstream `NOTICE` file records
that the project rewrites or derives code from DeepSeek Harness and other projects; the vendored
crate keeps its upstream license.

Local modifications from upstream:

- `Cargo.toml` gains an empty `[workspace]` table so the crate is standalone and does not join a
  parent workspace; it carries its own `Cargo.lock`.
- `src/tests.rs` loses a trailing blank line at EOF; this repository's pre-commit gate requires
  exactly one trailing newline.
- The `target/` directory of the upstream checkout is not vendored.

## Build and test

```sh
cargo build --release --target x86_64-unknown-linux-musl --manifest-path native/dsh-runner/Cargo.toml
cargo test --manifest-path native/dsh-runner/Cargo.toml
```

The musl target is required for the shipped binary: Linux packaging builds this crate and places
the result inside the packaged app, so it must not depend on the host's dynamic linker.