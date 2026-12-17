# Instructions for AI assistants

Follow these steps whenever you change files in this repository.

## 1. Choose the version bump

Pick the highest level that applies to the whole set of changes:

- **major**: breaks existing behaviour or data, or needs a manual migration.
- **minor**: adds a new feature, page or API route.
- **patch**: fixes a bug, or changes performance, wording or styling.
- **none**: only docs, comments, CI or developer tooling changed.

For **none**, skip steps 2 and 3.

## 2. Bump the version

Run `node scripts/version.js bump patch|minor|major --no-sync`, which changes only `VERSION.txt`. Never edit the version by hand, and leave `public/js/info.js` and the READMEs to the release workflow.
Bump once per delivery. If the top version in `CHANGELOG.md` has not been pushed yet, add to it instead of bumping again. Ask if you cannot tell.

## 3. Write the changelog

Add a section at the top of `CHANGELOG.md`, below the title, in this format:

    ## [x.y.z] - YYYY-MM-DD

    ### Added
    - One line per change, written for a reader of the release page.

Use `Added`, `Changed`, `Fixed`, `Removed` or `Security`, and only the headings you need.
Describe only changes actually made. Do not include secrets or personal data.

## Content Security Policy hashes

Do not regenerate or edit the `sha256-` hashes in `vercel.json` or `firebase.json`, and do not run `scripts/update-csp-hashes.py`. After every push to `main` the release workflow regenerates them from the inline scripts and handlers in `public/*.html`, commits the result and redeploys.

## 4. Deliver

- Output only the modified files, keeping their repository paths, and a comment-free `git_commands.txt`. Include `VERSION.txt` and `CHANGELOG.md` when the version was bumped.
- In `git_commands.txt`, for each file put `git add <file>` then `git commit` with a detailed message for that file. No co-author or session tags.
- End with `git pull --rebase` and then a single `git push`, so the release is built from the complete change. The release workflow pushes a version-sync commit to `main` after every push, so the remote is always ahead of the local copy and a plain `git push` is rejected.