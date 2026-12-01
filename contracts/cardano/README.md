# Invoice-Veil Cardano contract

Write validators in the `validators` folder, and supporting functions in the `lib` folder using `.ak` as a file extension.

```aiken
validator my_first_validator {
  spend(_datum: Option<Data>, _redeemer: Data, _output_reference: Data, _context: Data) {
    True
  }
}
```

## Building

```sh
aiken build
```

## Configuring

**aiken.toml**
```toml
[config.default]
network_id = 41
```

Or, alternatively, write conditional environment modules under `env`.

## Testing

You can write tests in any module using the `test` keyword. For example:

```aiken
use config

test foo() {
  config.network_id + 1 == 42
}
```

To run all tests, simply do:

```sh
aiken check
```

To run only tests matching the string `foo`, do:

```sh
aiken check -m foo
```

## Documentation

If you're writing a library, you might want to generate an HTML documentation for it.

Use:

```sh
aiken docs
```

## Resources

Find more on the [Aiken's user manual](https://aiken-lang.org).

## Invoice-Veil responsibilities

Phase 1 establishes the compiler, project layout, frozen datum types, and
blueprint build. The current validator is intentionally fail-closed: every mint
or spend is rejected until the Phase 2 transition and signature rules are
implemented and tested.

The completed validator will maintain one registry-token UTxO per invoice. Its
asset name is the public 32-byte `invoiceKey`, and its inline datum follows the
`RegistryDatum` type in `lib/invoice_veil/registry.ak`.

Required transitions and signers are frozen in `docs/interfaces.md` section 3:

| Operation | From | To | Required signers |
| --- | --- | --- | --- |
| register | no entry | Available | buyer |
| amend | Available | Available, version + 1 | buyer + supplier |
| pledge | Available | Pledged | supplier + lender |
| mark defaulted | Pledged | Defaulted | lender |
| close | Pledged or Defaulted | Closed | lender |
| cancel | Available | Cancelled | buyer + supplier |

Closed and Cancelled are terminal. A second pledge must reach the validator and
be rejected there; the off-chain package must not hide that rejection with a
state pre-check.

## Project structure and commands

```text
aiken.toml                         project and pinned stdlib dependency
lib/invoice_veil/registry.ak       frozen datum/state types and foundation test
validators/registry.ak             fail-closed Phase 1 validator entry points
plutus.json                        generated Plutus V3 blueprint
```

Run inside `contracts/cardano`:

```bash
aiken fmt --check
aiken check -D
aiken build
```

The project requires Aiken `v1.1.24` and `aiken-lang/stdlib` `v4.0.0`. Both are
pinned in `aiken.toml`; no Rust or Cargo installation is required.

## Phase 2

Phase 2 must implement the registry-token minting policy, all datum transition
rules, signer checks, token preservation, terminal-state protection, and Aiken
tests for unauthorized updates and a second pledge. No wallet creation,
deployment, or preprod transaction is part of this foundation.
