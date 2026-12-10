# CIS Kit Inspector & Auto-Filler (GitHub Pages Static App)

A **100% browser-side** PDF inspector, cross-page validator, auto-filler, and manual PDF editor for the 18-page Ardom Towergen CIS / Joining Kit.

- **Zero Server / 100% Free:** Runs directly on **GitHub Pages**.
- **100% Private:** PDFs are parsed and edited locally inside your browser using `PDF.js` and `pdf-lib` — candidate files never leave your computer.

## Deploy on GitHub Pages (100% Free)

### Option A: Upload directly on GitHub website (No Git CLI needed)
1. Create a new repository on [github.com/new](https://github.com/new) (e.g., `cis-kit-inspector`).
2. Click **uploading an existing file** and upload ONLY these 2 files:
   - `index.html`
   - `static_cis_engine.js`
   *(Optional: also upload `README.md` and `.gitignore`. Do **not** upload `sessions/`.)*
3. Go to **Settings -> Pages**:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main` -> `/ (root)` -> **Save**
4. Wait ~1 minute — your live URL (`https://<your-username>.github.io/<repo-name>/`) will appear at the top of the Pages settings.

### Option B: Push via Git CLI
```bash
git init
git add index.html static_cis_engine.js .gitignore README.md
git commit -m "Add static CIS Kit Inspector for GitHub Pages"
git branch -M main
git remote add origin https://github.com/<your-username>/<repo-name>.git
git push -u origin main
```
Then enable **Settings -> Pages -> `main` / `(root)`**.
