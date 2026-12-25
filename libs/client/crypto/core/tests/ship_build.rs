//! S8a acceptance: Given a ship build, Then `vectors` and `test-utils` are off.
//!
//! A ship build is `cargo build` with default features: the normal dependency
//! graph. `cargo tree --edges normal` prints the features cargo enables there.

use std::process::Command;

fn tree(edges: &str) -> String {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
    let out = Command::new(cargo)
        .args(["tree", "--edges", edges, "--prefix", "none", "--format", "{p} [{f}]"])
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .expect("cargo tree runs");
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap()
}

fn features_of<'a>(tree: &'a str, krate: &str) -> Vec<&'a str> {
    let line = tree
        .lines()
        .find(|l| l.starts_with(&format!("{krate} v")))
        .unwrap_or_else(|| panic!("{krate} not in tree:\n{tree}"));
    let inner = &line[line.rfind('[').unwrap() + 1..line.rfind(']').unwrap()];
    inner.split(',').filter(|s| !s.is_empty()).collect()
}

#[test]
fn a_ship_build_has_default_features_only_and_no_vectors_or_test_utils() {
    let t = tree("normal");
    assert_eq!(features_of(&t, "wt-crypto-core"), ["default"]);
    let openmls = features_of(&t, "openmls");
    assert!(!openmls.contains(&"test-utils"), "openmls features: {openmls:?}");
    for crate_name in ["openmls_rust_crypto", "openmls_basic_credential", "openmls_memory_storage"] {
        let f = features_of(&t, crate_name);
        assert!(!f.contains(&"test-utils"), "{crate_name}: {f:?}");
    }
}

/// The check is live: with dev edges included (what `cargo test` builds) the
/// same graph does carry `test-utils`, so the ship assertion above can fail.
#[test]
fn the_test_graph_does_carry_test_utils() {
    let t = tree("normal,dev");
    assert!(features_of(&t, "openmls").contains(&"test-utils"));
}

#[test]
fn the_crate_declares_no_vectors_feature_in_its_default_set() {
    let manifest = std::fs::read_to_string(format!("{}/Cargo.toml", env!("CARGO_MANIFEST_DIR"))).unwrap();
    assert!(manifest.contains("default = []"));
}

/// `cargo test` unifies dev-dependency features into the library, which can hide a
/// ship-build compile error (an API that exists only under `test-utils`). Build the
/// library the way a ship build does, in its own target dir, and require success.
#[test]
fn the_library_compiles_without_dev_dependency_features() {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
    let target = format!("{}/target/ship-check", env!("CARGO_MANIFEST_DIR"));
    let out = Command::new(cargo)
        .args(["build", "--lib", "--locked"])
        .env("CARGO_TARGET_DIR", target)
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .expect("cargo build runs");
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
}
