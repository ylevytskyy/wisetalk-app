//! S8b: Given a ship build of the native crate, Then it uses default features only and
//! no `test-utils` anywhere in its normal dependency graph.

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
fn the_native_ship_graph_has_no_test_utils_and_no_extra_core_features() {
    let t = tree("normal");
    assert!(features_of(&t, "wt-crypto-uniffi").is_empty(), "the crate declares no features");
    assert_eq!(features_of(&t, "wt-crypto-core"), ["default"]);
    for c in ["openmls", "openmls_rust_crypto", "openmls_basic_credential", "openmls_memory_storage"] {
        assert!(!features_of(&t, c).contains(&"test-utils"), "{c}");
    }
}

/// The crate is unpatched: it resolves openmls from the registry, not the vendored copy.
#[test]
fn the_native_graph_links_registry_openmls_not_the_vendored_patch() {
    let t = tree("normal");
    let line = t.lines().find(|l| l.starts_with("openmls v")).unwrap();
    assert!(!line.contains("vendor"), "{line}");
}
