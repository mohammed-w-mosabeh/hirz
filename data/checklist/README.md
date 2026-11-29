# Security checklist

`checklist.yaml` lists the items of Hirz's personal security checklist (PLAN §2.5, ADR 0015). It holds
keys and metadata only; the text lives in the i18n catalogs as `checklist.items.<key>.title` and
`checklist.items.<key>.details`, in English and Arabic. Sections are `checklist.section.<key>`.

Fields: `key`, `section`, `priority` (`essential` | `optional` | `advanced`), optional `profiles`
(defaults from priority: essential → all, optional → elevated + high_risk, advanced → high_risk),
optional `weight` (defaults essential 3, optional 2, advanced 1), `effortMinutes`, optional `auto`
(an auto-check key, see ADR 0015).

## Attribution

This checklist is **adapted from** the
[Personal Security Checklist](https://github.com/Lissy93/personal-security-checklist) by Alicia Sykes
(© Alicia Sykes 2020–2024). The upstream `LICENSE` file is
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); its README states the MIT licence. Hirz
honours both. **Changes:** items were selected, reworded and shortened, translated into Arabic, and
given priorities, weights, profiles and automatic checks; Hirz-specific items were added. The
material is provided as is, without warranties.

MIT notice (as stated in the upstream README): Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated documentation files, to deal in the Software
without restriction, subject to the copyright notice and this permission notice being included in
all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT
WARRANTY OF ANY KIND.
