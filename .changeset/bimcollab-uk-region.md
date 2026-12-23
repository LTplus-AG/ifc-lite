---
"@ifc-lite/source-bimcollab": minor
"@ifc-lite/viewer": patch
---

Add BIMcollab's UK region to the Documents source. This is built in but not yet confirmed on a real UK space. The provider asks the EU Documents host first. After a 404 or 403 for the space it asks the UK host, and it keeps to the region that serves the space. The user's access token and space ID can therefore reach both regions.

`DirectBimcollabTransport` now accepts only the two BIMcollab Documents origins as its optional second argument and throws for any other. A relay needs the new `docs/uk/<spaceGuid>/…` route to serve UK spaces.
