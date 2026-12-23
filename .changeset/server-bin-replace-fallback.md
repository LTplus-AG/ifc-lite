---
"@ifc-lite/server-bin": patch
---

Replace an older fallback server automatically. Installing a new version before its server archives were published left the previous server in use until it was downloaded by hand. Later starts now try the exact release again, and keep the working server and print the reason if it cannot be fetched yet.
