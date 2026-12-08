# Drops the npm import path entries from a Syft SBOM.
# Some npm packages hold a package.json per import path, such as
# rxjs/operators inside rxjs. Syft lists each as a package with the version
# UNKNOWN and no license. The package itself is listed with its version, so
# the import paths are dropped, together with their dependency entries.
#
# Usage: jq -f .github/scripts/sbom/drop-import-paths.jq sbom.cdx.json

def is_npm: (.purl // "") | startswith("pkg:npm/");
([.components[] | select(is_npm and .version != "UNKNOWN") | .name] | unique) as $packages
| def is_import_path:
    is_npm and .version == "UNKNOWN"
    and (.name | split("/") as $parts
      | any(range(1; $parts | length); $parts[:.] | join("/") | IN($packages[])));
[.components[] | select(is_import_path) | .["bom-ref"]] as $dropped
| .components |= map(select(is_import_path | not))
| .dependencies |= map(
    select(.ref | IN($dropped[]) | not)
    | if .dependsOn then .dependsOn -= $dropped else . end)
