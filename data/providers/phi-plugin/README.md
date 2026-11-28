# Community song and alias data

Source: https://github.com/Catrong/phi-plugin

`info.csv` is a tab-separated song metadata table. `nicklist.yaml` contains the pinned offline alias snapshot. `provenance.json` records the metadata commit, the separate alias commit, and file SHA-256 checksums. The upstream license is retained in `LICENSE`.

`release-timeline.json` records actual Phigros release labels and Android build codes. It combines the version headings in `SteveZMTstudios/Phigros-history/ver_data/VersionList_{1,2,3}.x.md` with `Catrong/phi-plugin/resources/info/oldInfo/*/info.json`. The `release-timeline-provenance.json` file pins both snapshots and later additions. Non-main hints choose two or three adjacent distinct labels containing the song's introduction version. This list is independent of the Phiguess application version.

These are community-maintained records, not an official Phigros API. Phiguess uses a local snapshot for judging and does not send player answers or credentials to this provider. No plugin application code is imported.

Run `npm run aliases:sync` with the target database configuration to update managed aliases. Local additions belong in `data/catalog/aliases.local.json`, keyed by upstream song ID. Network or validation errors keep the previous database snapshot intact.
