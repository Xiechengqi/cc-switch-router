use super::*;
use crate::request_moderation::builtin::BUILTIN_RULES;

fn category(key: &str, mode: CategoryMode) -> CategoryRow {
    CategoryRow {
        key: key.to_string(),
        name: key.to_string(),
        builtin: true,
        mode,
        model_blockable: true,
        guard_category: None,
        sort: 0,
        revision: 1,
    }
}

#[test]
fn category_mode_follows_global_switch() {
    let mut snap = Snapshot::empty();
    snap.categories = vec![
        category("terror", CategoryMode::Enforce),
        category("political", CategoryMode::Inherit),
        category("sexual", CategoryMode::Observe),
    ];
    assert_eq!(snap.effective_mode("terror"), Mode::Off);
    snap.settings.mode = Mode::Observe;
    assert_eq!(snap.effective_mode("terror"), Mode::Enforce);
    assert_eq!(snap.effective_mode("political"), Mode::Observe);
    assert_eq!(snap.effective_mode("unknown"), Mode::Observe);
    snap.settings.mode = Mode::Enforce;
    assert_eq!(snap.effective_mode("sexual"), Mode::Observe);
    assert_eq!(snap.effective_mode("political"), Mode::Enforce);
}

#[test]
fn builtin_rules_compile_into_one_set() {
    let defs = BUILTIN_RULES
        .iter()
        .enumerate()
        .map(|(i, rule)| rule.def(i as i64 + 1))
        .collect();
    let (set, errors) = RuleSet::compile(1, defs);
    assert!(errors.is_empty(), "{errors:?}");
    assert_eq!(set.rules.len(), BUILTIN_RULES.len());
}

#[test]
fn metrics_json_lists_every_failure_kind() {
    let metrics = Metrics::default();
    metrics.failure(GuardFailure::Timeout);
    let json = metrics.to_json();
    assert_eq!(json["guardFailures"]["timeout"], 1);
    assert_eq!(
        json["guardFailures"].as_object().unwrap().len(),
        FAILURES.len()
    );
}
