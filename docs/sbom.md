# Image SBOM

Every release attaches a CycloneDX SBOM per platform image, such as
`pictosearch-linux-amd64.cdx.json`, and signs it as an attestation on that
image's digest. `.github/workflows/sbom.yml` generates and signs the SBOMs.
`.github/sbom.json` sets the supplier, the license and the packages each SBOM
must list. The release run fails when one of them is missing.

List the platform digests of a release, then verify one:

```bash
docker buildx imagetools inspect ghcr.io/kitsteam/pictosearch:<tag>
gh attestation verify oci://ghcr.io/kitsteam/pictosearch@sha256:<platform digest> \
  --repo kitsteam/pictosearch \
  --predicate-type https://cyclonedx.org/bom \
  --signer-workflow kitsteam/pictosearch/.github/workflows/sbom.yml \
  --source-ref refs/tags/<tag>
```

Scan an SBOM with Grype:

```bash
gh release download <tag> --repo kitsteam/pictosearch --pattern '*.cdx.json'
grype sbom:pictosearch-linux-amd64.cdx.json
```
