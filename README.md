# BTPTracker
A browser extension for speedrunning [Block The Pig](https://www.mathplayground.com/mobile_block_the_pig/). It times the run, tracks the eight achievements, resets the game in one click, can record your runs, and has a training mode that shows where the pig is going.

## Timing

- The clock starts when round 1 begins. Menus and the tutorial are not timed.
- The clock stops when you open the achievement menu with all eight achievements collected. This is the same moment a run without the extension ends, so times are comparable.
- Each achievement shows the time you earned it.
- Refreshing the page mid-run does not stop or reset the clock. Closing the tab ends the run.

## Tiles

Rounds shows rounds cleared since the last game over. Pigs shows the total caught. Chase and Build show how many times the pig has moved this round.

## Recording

Press the gear and tick Record runs. From your next run on, REC shows while you are being recorded, and the video is saved to your downloads a few seconds after the clock stops. It looks like the tab, with your mouse pointer and the game's sound, at about 10 MB per minute.

- To keep only good runs, type a time such as 23:45 next to Only save under. After a slower run you can still press Save video before you reset.
- Refreshing is fine. You still get one video. It holds the last picture while the page loads, so it stays in step with the clock, and the sound comes back with your next click. If your browser cannot record MP4, you get separate files instead.
- Resetting, turning on training or closing the tab throws the video away.
- NO REC means this run will not have a video, for example because you turned recording on halfway.

## Training mode

Press the Training button to turn it on or off. While it is on:

- The yellow line is the pig's planned way out, and NEXT marks its next move.
- The pig moves after your block lands, so point at a free cell to see what it would do if you blocked there. A green cell means that block traps it.

The boards are randomized, but the pig is deterministic.

**Runs are never timed in training mode.** If you turn it on during a run, the button asks you to click again, and then that run is over. To start a timed run afterwards, turn it off and press Reset run. A new tab starts with it off.

## Reset run

Wipes the Block The Pig save and reloads the page, ready for a new run. There is no confirmation.

If the save already has progress when the page opens, the clock will not start until you reset.

## To Install

Download and unzip this repository.

### On Chrome

Needs Chrome 111 or newer. Type `chrome://extensions/` into the URL. On this page, turn on developer mode, click 'Load unpacked' and select the downloaded folder.

To update, replace the files, click the reload icon on the extension's card, then refresh the game.

### On Firefox

Needs Firefox 128 or newer. Type `about:debugging#/runtime/this-firefox` into the URL. Click 'Load Temporary Add-on...' and select `manifest.json` in the downloaded folder. Note that this step will need to be repeated every time Firefox is restarted.

## For developers

There is no build step, and there are no dependencies. The extension asks for no permissions, recording included, and makes no network requests of its own. The icons are the game's own images.

`content.js` runs in the page itself (`"world": "MAIN"`), because whether the achievement menu is open is only visible in the game's memory. It reads these values and never writes to them:

| What | Where |
|---|---|
| Current screen | running layout: `MenuLayout`, `TutorialLayout`, `FieldLayout` |
| Achievement menu open | `ShowAchievements` in `MenuEvents` |
| Rounds cleared | `LevelId` in `FieldEvents`, back to 0 when the pig escapes |
| Pig moves this round | `StepCount` in `FieldEvents` |
| Blocks left before the pig moves | `UserStoneCount` in `FieldEvents` (training only) |
| Where the pig and blocks are | the object labelled `BOARD` (training only) |
| Achievements, pigs caught, top round | `btp_*` keys in `localStorage` |

Recording copies the game's canvas each time the game draws, draws the panel beside it, and listens to the sound the game plays. Nothing else on the screen can end up in the video. Until a run ends, the video is kept in the browser's own storage for the site (IndexedDB, `btptracker`), so it can carry on after a refresh. What a closed tab leaves there is deleted the next time the game is opened.

`planEscape` repeats the game's own logic: after each block the pig finds the shortest route to every edge cell, heads for the closest, and takes one step. Ties go to the first edge cell checked (top row, bottom row, left side, right side), and between equal routes to that cell, to the one that changes direction.

If the game is ever rebuilt and these cannot be found, the panel says "Can't read the game, timer is off" instead of showing a wrong time.

## Credit
To Arlo for the initial build and idea this was forked from
