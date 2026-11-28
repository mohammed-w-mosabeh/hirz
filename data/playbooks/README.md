# Breach remediation playbooks

One YAML file per playbook (PLAN §2.2, ADR 0011). A breach's plan is every playbook whose `dataClasses`
(HIBP data class names, case-insensitive) or `flags` match, ordered by `priority` (highest first).
Playbooks with `always: true` are added to every plan.

Text lives in the i18n catalogs, not here: `playbooks.<key>.title` and `playbooks.<key>.steps.<step>`,
in English and Arabic. The i18n test fails if a key is missing.
