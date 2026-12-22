# Updating this fork

This fork (`jpsoriaga/t3code`) adds one simple to-do board for all projects on top of upstream
[`pingdotgg/t3code`](https://github.com/pingdotgg/t3code). The installed app has auto-updates
off, so it only changes when you rebuild it.

## Pull upstream, rebuild, reinstall

```sh
cd ~/SideProject/t3code && git checkout main && git pull --ff-only origin main
git fetch upstream && git merge upstream/main          # resolve conflicts, then commit
vp i && vp run check:changed                           # board tests run as part of this
git push origin main
env -u GITHUB_REPOSITORY -u T3CODE_DESKTOP_UPDATE_REPOSITORY vp run dist:desktop:dmg:arm64
sh scripts/fork-install-mac.sh                         # then quit T3 Code (Cmd+Q) when ready
```

`fork-install-mac.sh` refuses a build whose embedded commit is not `HEAD`, then detaches into its
own session, so it survives the app quitting even when an agent inside T3 Code starts it.
It waits for T3 Code to quit (it never force-quits), backs up `~/.t3/userdata` to
`~/.t3/userdata-backup-<timestamp>`, moves the current app to `~/Applications` (an official build
becomes `Old T3 Code.app`, a fork build `T3 Code fork <commit>.app`; nothing is deleted), installs
the new one, clears Gatekeeper quarantine, checks the installed commit, re-registers it with Launch
Services and reopens it. Each run appends to `~/.t3/fork-install.log` and ends with
`INSTALL OK <commit>` or `INSTALL FAILED: <reason>` (a failed check restores the previous app):

```sh
tail -20 ~/.t3/fork-install.log
```

- Merge, don't rebase: `main` is already pushed.
- Leave `GITHUB_REPOSITORY` / `T3CODE_DESKTOP_UPDATE_REPOSITORY` unset when building. Without them
  the app ships no update feed (`app-update.yml`), so it can never replace itself with upstream.
- The About panel reads `fork · <commit>`, so you can check which build you are running.

## Database safety

Your data stays in `~/.t3/userdata`, shared with the official app. The board tables
(`project_board_cards`, `project_board_projects`, `project_board_card_pictures`) are created and altered at server start with
`IF NOT EXISTS` and column checks, outside upstream's numbered migrations, so upstream migrations
never clash with them. Tables and columns from earlier, larger boards stay in place but are unused.

Pictures in notes are files named `attachments/board-<card id>-…`; the database only holds references.
Deleting a picture or its card deletes the file.

The first start of this build copies each card's saved prompt and checklist into its notes, once per
card and in a transaction. The original columns keep their values.

Upstream migrations still run on your real database the first time a new build starts, which is
why the install script takes a backup first. To roll back, quit the app and copy the backup over
`~/.t3/userdata`.
