# Lit

A minimal web browser built on Chromium (via [Electron](https://www.electronjs.org/)).

It opens on a centered search box: type a search or an address and press Enter. After that the box becomes the address bar at the top of the window. It makes the page's site stand out, and leaves out `https://` until you click it to edit the address.

Each window has tabs; every new tab starts on the same search box. Links that open a new window (and `window.open`) open as a tab next to their page, keeping their link to it, so sign-in popups work. A ⌘-clicked link opens in a new tab next to its page, in the background, and a note at the pages' bottom right says so, with the page's title; click it to switch to the tab. It goes after a few seconds, or once you switch to the tab; more tabs opened meanwhile count up in it. The same goes for a bookmark, shortcut, History page or Back/Forward ⌘-clicked, and Open Link in New Tab. Closing a window's last tab closes the window, and Lit keeps running with no windows open, like other Mac browsers; turn on Keep the last window open in Settings › Tabs to have your only window open a new tab instead.

| Shortcut | Action |
| --- | --- |
| ⌘T / ⌘N | New tab / new window |
| ⇧⌘N | New private window |
| ⇧⌘T | Reopen the last closed tab or window |
| ⌘Y | History |
| ⌥⌘L | Downloads |
| ⌘W / ⇧⌘W | Close tab / close window |
| ⌥⌘W | Close other tabs |
| ⌘L | Focus the address bar |
| ⌘, | Settings |
| ⇧⌘P | Command palette |
| ⇧⌘M | Manage profiles |
| ⌃Tab, ⇧⌘] / ⌃⇧Tab, ⇧⌘[ | Next / previous tab |
| ⌘1–⌘8, ⌘9 | That tab, last tab |
| ⌘B | Show or hide the tab sidebar |
| ⌥⌘A | Show or hide the agent sidebar |
| ⌥⌘S | Split view, or back to one tab |
| ⌘R, ⌘[, ⌘] | Reload, back, forward |
| ⌘= or ⌘+, ⌘-, ⌘0 | Zoom in, zoom out, reset zoom |
| ⌘D | Bookmark the page, or edit its bookmark |
| ⇧⌘B | Show or hide the bookmark bar |
| ⌘F | Find in page |
| ⌘G / ⇧⌘G | Next / previous match |
| ⌘P | Print the page |
| ⌥⌘P | Picture in picture |

Back, forward and reload buttons sit before the address bar once a tab has a page. ⌘-click or middle-click Back or Forward to go there in a new tab, with the tab's back/forward history; right-click or hold it to list the pages that way. A plain click passes over pages a site added to the list without you doing anything there, as in Chrome; a new tab and the list don't, as Electron doesn't say which those are. Reload becomes Stop while the page loads, and ⇧-click reloads without the cache. Stopping a tab before its first page brings back its search box.

Zoom is per site, as in Chrome: zooming a page zooms every tab on that site, and Lit remembers it for next time (in `zoom.json` in the app's data folder). A page that is not at the default zoom, or whose site has a zoom of its own, shows its zoom at the right of the address bar; click it, or press ⌘0, to go back to the default zoom set in Settings.

PDFs open in Chromium's PDF viewer, with its own toolbar to go through the pages, zoom, rotate, draw on, download and print them. ⌘F finds in them and ⌘P prints them, as on other pages. In a PDF, ⌘+ and ⌘- zoom the PDF itself, through the viewer's steps, and ⌘0 fits it to the window's width again; its site's zoom is left alone, and the viewer's toolbar shows the zoom instead of the address bar. A PDF the site sends as an attachment downloads instead. Lit is in Finder's Open With for PDFs (see [Default browser](#default-browser)).

⌘F opens a find field at the end of the address row. It highlights matches as you type and shows the count; Enter and ⇧Enter (or ⌘G and ⇧⌘G) move between them, and Escape closes it. Each tab keeps its own search, and reopening brings back the tab's last one.

When a page goes full screen, as a video does, it fills the whole screen and the toolbar hides until it is done. Switching tabs, ⌘L, ⌘F, a site asking for permission or a sign-in, or taking the window out of full screen ends it. A window that was already full screen stays so; a page's full screen is not brought back when its window reopens.

⌥⌘P (View › Picture in Picture) takes the page's video out into a small window of its own that floats over every other window, and puts it back. It takes the video playing, else the one with sound, else the biggest, in any frame of the page (an embedded YouTube player too), unless the site turned picture in picture off for it or its frame; a video that won't go in passes to the next. Right-click a video for Picture in Picture to take that one, or Exit Picture in Picture. On a page with no video, ⌥⌘P puts away the video floating from another tab. Only one video floats at a time: a new one replaces it. When you switch to another tab while a video plays with sound of its own (not muted, and bigger than a thumbnail), it goes on floating, and goes back into its page when you come back to its tab; one you took out yourself stays out. Turn this off with Picture in picture when you leave a tab in Settings › Tabs.

A tab playing sound shows a speaker. Click it to mute the tab, and again to unmute it; so do Mute Tab in the tab's right-click menu and Mute or Unmute Tab in the File menu. A muted tab shows a crossed-out speaker, even while nothing plays, and stays muted as it moves to other pages, until it closes: a reopened, restored or duplicated tab is not muted. When tabs are too narrow for both, the speaker takes the place of the tab's icon, and only the active tab's can be clicked.

Drag a tab to move it along the strip, or onto the page to split it (see split view below). Middle-click closes a tab. In the tab strip, arrow keys move between tabs, ⇧← and ⇧→ move the tab itself, and Delete closes one.

Turn on Vertical tabs in Settings › Tabs to list the tabs down a sidebar on the window's left instead, each with its full title; the address bar moves up into the title bar, beside the window's buttons and right of the sidebar, and the page sits to its right, just under it. The + button, centered just below the last tab, opens a new tab. Drag the sidebar's right edge to make it wider or narrower (140 to 400 points); drag it most of the way in and it snaps to a rail of just the tabs' icons. Double-click the edge, or use Reset in Settings › Tabs, to put it back to 220. With the edge focused, ← and → move it too. Every window of a profile shares the width, and the sidebar never leaves the address bar less than 480 points; in a window under 700 points wide it is always the rail of icons. There ↑ and ↓ move between tabs, ⇧↑ and ⇧↓ move one, and dragging works up and down. ⌘B (View › Show Tab Sidebar), or the sidebar button just right of the window's buttons, slides the sidebar away, giving pages the whole width, and back again; the tab shortcuts still work while it is hidden. With tabs across the top, ⌘B turns vertical tabs on.

Split view shows up to four tabs at once, side by side, one above another, or both, as a grid. Drag a tab from the strip onto the page: drop it near an edge of the page to split it there, the dragged tab taking that half, which shows as you drag. Dragged onto a page already in split view, a tab goes beside that page (once there are four, only the middle works); dropped in the middle of a page, it takes that page's place, or, if it is in the split already, the two trade places. A tab of the split dragged to another edge moves there, so you can rearrange the panes, stacking two side-by-side pages one above the other, say. ⌥⌘S (View › Split View) opens a blank tab beside the one you are on, whatever new tabs open: type an address in it, or pick one of your other tabs to go there instead. Right-click a tab and choose Open in Split View to put it beside the tab you are on: a new split of the two, or, in split view, next to the page with the ring, to its right if that page is wider than tall, else under it. The toolbar is for the page with the ring around it; click another page to switch to it. Drag a divider between pages to resize the two beside it, or double-click it to share its row or column evenly; when it has focus, ← and → (↑ and ↓ between pages one above another) move it. Switching to another tab shows that tab alone, and any of the split's tabs brings the split back; the strip outlines them. Remove from Split View, in a tab's menu of a split of three or four or in the View menu for the tab you are on, takes that tab out, the rest staying split; ⌥⌘S again or Close Split View in a split tab's menu goes back to one tab at a time, and so does closing tabs until one is left. Pages in split view are always framed, so there is room for the dividers and the ring. A page that goes full screen takes the whole window. The split comes back with its window, after Reopen Closed Tab or the next launch.

Tabs you haven't looked at for 30 minutes go to sleep: their page closes, freeing its memory, and their icon fades. A sleeping tab keeps its title, icon and back/forward history, with each page's scroll position and what was typed into it, and loads again when you click it (or Reload it from its right-click menu). The tabs of a split view on show never sleep. A tab stays awake while it plays sound or has a video in picture in picture, shows a document its page made (a `blob:` address, which can't be loaded again), is full screen, asks you something, uses your camera, microphone or screen, is being shared, has its Developer Tools open, or is on a site allowed to show notifications, so mail and chat keep notifying you. A page you typed into, or drew on, stays awake until it moves to another page, as a half-written draft couldn't be brought back, and so does one that would ask before you leave it, until you next look at it. A sleeping tab is not offered when a site asks to share a tab; click it first. Set how long tabs wait, or Never, in Settings › Tabs. Sleeping breaks a popup's link back to the page that opened it, which matters only for a sign-in popup left open that long.

⇧⌘T brings back the last tab you closed (⌘W, its close button, middle-click) as it was then, with its back/forward history, in its old place. A closed window comes back with all its tabs, and tabs closed from it before go back into it. Lit remembers up to 50 closed tabs by default (see Settings), counting each tab of a closed window. They are kept in memory only, so Lit forgets them when it quits; a page closing itself (such as a sign-in popup) is not remembered.

When Lit opens again, it reopens the windows and tabs that were open when it quit, each window where it was and each tab with its back/forward history, the window that was in front last. Windows closed before quitting stay closed. When none of the windows it would reopen had a page, only new tabs (the search box, or what New tabs open opens), Lit reopens nothing and starts afresh, with the [profile picker](#profiles) if it is on. The session is saved to `session.json` in the app's data folder as it changes, so a crash loses little. Turn this off in Settings › Tabs to start with a new window instead (or the [profile picker](#profiles)); each profile has its own setting, so only the profiles that keep it on reopen their windows.

## Command palette

⇧⌘P (View › Command Palette) opens a search field over the window that runs any command by name. It lists every command in the menu bar, with its shortcut (New Tab, Show Previous Tab, Reopen Closed Tab, Bookmark This Page, Settings, a profile to switch to…), the window's other tabs, to switch to, and the settings one press can change: each on/off setting, to flip (its state shows next to it), and each option of the others, such as Search engine: Bing. Type any words of a command, its menu, or its setting's section or description; "suggestions" or "toggle suggestions" finds Suggest pages as you type. ↑ and ↓ pick one, Enter or a click runs it, and Escape or ⇧⌘P again closes the palette.

## Profiles

A profile is a separate place to browse: each has its own sign-ins, cookies and site data, so you can be signed in to different accounts of the same site, and its own history, closed tabs, bookmarks, saved passwords, addresses and cards, downloads list, site zooms, site permissions, extensions and settings (all but keyboard shortcuts; see [Settings](#settings)).

Every window belongs to one profile. Once there is more than one, a button with the profile's color and first letter sits at the right of the tab strip, and window titles end with the profile's name. The button, or the Profiles menu, switches to another profile: its window used last comes to the front, or a new one opens. New windows take the profile of the window they are opened from (with none open, the one used last), unless the profile picker below asks; private windows always do.

With more than one profile, Lit asks who's browsing for each new window: ⌘N (File › New Window), Lit opening with no windows to reopen, and a click on its Dock icon with none open. A window lists each profile as a card with its color and first letter, and clicking one opens a new window of it. Add profile makes a new one and opens its window at Settings › Profiles, to name it. Show for new windows, at the bottom, turns the picker off (or on, as Choose a profile for new windows in Settings › Profiles); with it off, or only one profile, ⌘N opens a window in the profile of the window you are in, and Lit and its Dock icon one in the profile used last. ⌘W closes the picker.

⇧⌘M (Profiles › Manage Profiles) opens the Profiles section of Settings, to add, rename, recolor, open or delete profiles. Deleting one asks first, then closes its windows and deletes all it holds; files it downloaded stay. The first profile, which has everything from before there were profiles, can be renamed but not deleted.

The profiles are listed in `profiles.json` in the app's data folder (one Lit can't read is kept as `profiles.json.bad`). The first profile's files are in the data folder itself, where this README says, and the others' in `Profiles/<id>/`, with their site data in `Partitions/profile-<id>/`. What Chromium still holds of a deleted profile is removed at the next launch.

## Bookmarks

The star at the end of the address bar, or ⌘D, adds the page to the bookmark bar, the row below the address bar (at the top of a new tab), which is hidden while there are no bookmarks. A form then offers to change its name, address or folder, or delete it; the star stays filled on a bookmarked page, and pressing it again reopens the form. Click a bookmark to open it here, or ⌘-click or middle-click for a new tab. Drag bookmarks to reorder them, on the bar or in its lists, or onto a folder to put them in it. Those that don't fit are listed by the » button at the bar's end.

Right-click a bookmark to open it in a new tab, window or private window, copy its address, edit it or delete it. Right-click the bar to add a page or a folder, or hide the bar. A folder's menu opens all its pages, renames or deletes it; folders hold pages, not other folders. Typing in the address bar lists matching bookmarks first, marked with a star.

Bookmarks are saved to `bookmarks.json` in the app's data folder, each with a copy of its site's icon, so drawing the bar never contacts a site. A file Lit can't read is kept as `bookmarks.json.bad`. A profile's private windows show the same bar, and a page bookmarked in one is kept after it closes.

## New tab shortcuts

A new tab shows your shortcuts under its search box: a row of the sites you save, each a round icon with its name. Click Add shortcut to save one (a name, which can be left empty for the site's, and its address); there is room for 20, one for each address (two pages of one site can each have one). Click a shortcut to open it here, or ⌘-click or middle-click for a new tab. When they don't fit in a row of up to seven, the row's last place is Show more, which shows them all. Drag one to put it somewhere else. Right-click a shortcut, or use the ⋯ that shows on it, to open it in a new tab, window or private window, copy its address, edit or remove it, or hide them all (Settings › New Tab Page brings them back).

A shortcut's icon comes from its site when you add it (an icon its home page names, or its `/favicon.ico`), and otherwise from the first page of that site you visit outside a private window; until then it shows the first letter of its name. Shortcuts are saved to `tiles.json` in the app's data folder, a list for each profile, kept as `tiles.json.bad` if Lit can't read it. Private windows don't show them.

## Quick search

Type a site's shortcut with your search to search that site instead of your search engine: `!yt lofi beats` searches YouTube, `!wiki Taiwan` Wikipedia, and `react hooks !gh` GitHub (the shortcut can come first or last). A shortcut alone, such as `!yt`, opens the site.

Typing `!` lists the sites under the address bar, narrowing as you type (`!y` lists Yahoo, whose shortcut is exactly `y`, then YouTube). Tab completes the first match and keeps the cursor ready for your search. Use ↓ and ↑ to highlight another site, then Tab or Enter to pick it, or click a site. Picking a site, or typing its whole shortcut and a space (or Tab), turns the shortcut into a chip with the site's icon and name at the start of the field, which then holds just your search; Enter sends it. Backspace at the start of the search puts the shortcut back as text, and Escape or leaving the field drops it.

These sites come with Lit:

| Site | Shortcuts |
| --- | --- |
| YouTube | `yt`, `youtube` |
| Wikipedia | `wiki`, `w` |
| Google | `g`, `google` |
| DuckDuckGo | `ddg`, `duck` |
| GitHub | `gh`, `github` |
| Google Maps | `maps`, `map` |
| Reddit | `r`, `reddit` |
| X | `x`, `twitter` |
| ChatGPT | `gpt`, `chatgpt` |
| Claude | `claude` |
| Perplexity | `pplx`, `perplexity` |
| Gemini | `gemini` |
| Grok | `grok` |
| Stack Overflow | `so`, `stack` |
| npm | `npm` |
| LinkedIn | `li`, `linkedin` |
| Amazon | `amz`, `amazon` |
| IMDb | `imdb`, `movie` |
| Google News | `news` |
| Yahoo | `y`, `yahoo` |

The search goes straight to the site; your search engine never sees it.

Settings › Search lists every site under Quick search. Click a site's Edit to change its name, its shortcuts (up to five, separated by spaces, in any language) or its search address, such as `https://zh.wikipedia.org/w/index.php?search=%s` for Wikipedia in Chinese; Restore default in the same form sets a built-in site back as it comes, leaving it on or off. Its switch turns a site off without forgetting it. Add site adds your own: a name, shortcuts, and the address of a search on that site with `%s` where the search goes, which you can copy from the address bar after searching that site for something. A site you add shows the first letter of its name as its icon, and its shortcut alone opens its home page. A shortcut belongs to one site, so to give one to another site, take it off the first. Each profile has its own sites, saved to `quick-search.json` in the app's data folder (kept as `quick-search.json.bad` if Lit can't read it); only what you changed is saved, so built-in sites Lit adds later still show up, and never take a shortcut you gave a site.

To add a built-in site, add it to `SITES` in `src/quicksearch.js` with its icon in `src/sites/`. The icons come from [SVGL](https://svgl.app/), [Simple Icons](https://simpleicons.org/) and the sites' brand pages, as in the [QuickSearch](https://github.com/JimmyWuReal/quick-search) extension this comes from.

## Extensions

Lit runs Chrome extensions from the [Chrome Web Store](https://chromewebstore.google.com/). Open an extension's page in the store (Open store in Settings › Extensions, which Window › Extensions also opens) and click its Add button; Lit says what the extension could do (read and change your data on all websites, read your browsing history and the like, in Chrome's words, and, which Chrome doesn't say, read and change your cookies) and adds it once you agree. An extension asking later for more than it was added with asks the same way, unless what it asks for needs no warning, and so does an update that would let it do more: refused, the version before stays, and the next check for updates asks again.

An extension gets only what it asked for, as in Chrome: cookies need the `cookies` permission and the site, a tab's address and title need the `tabs` permission or the site (or `activeTab`, for the tab a click on its button or right-click item was on), adding CSS to a page needs the site, and navigations need `webNavigation`. A tab that hasn't loaded anything yet (a new tab) is at `chrome://newtab/`, Chrome's new tab page, so extensions treat it as one, as AdBlock's popup does.

An extension with a toolbar button shows it at the right of the tab strip, before the ad blocking shield, with the badge it sets for the page on show (dimmed while the extension turns it off). Click it for its popup (links in the popup open as tabs), or right-click it to open its store page, side panel or options, go to Settings › Extensions, or remove it. Items extensions add to the right-click menu sit above Inspect Element.

Content blockers such as uBlock Origin Lite, AdGuard, Adblock Plus and Ghostery block as they do in Chrome: Lit applies their `declarativeNetRequest` rules (their rulesets, and the rules they add as they run) to the profile's requests, after its own [ad blocking](#ad-blocking), and shows how much they blocked on their badge when they ask it to. Extensions that watch requests (`chrome.webRequest`) hear of those on the sites they may reach.

An extension can also:

- Have keyboard shortcuts (`chrome.commands`). The keys it suggests work unless Lit or another extension uses them; Settings › Extensions lists each one's, to change or remove.
- Show a side panel at the right of the pages, one at a time per window, for the tab on show. Its button opens and closes it if the extension says so; otherwise its button's right-click menu does.
- Replace the new tab page: new tabs open it (with an empty address bar) unless the New tabs open setting names an address.
- Run user scripts (`chrome.userScripts`), as Tampermonkey and Violentmonkey do, on the sites it may reach, in a world of its own or the page's. Lit allows this for any extension that asks for the permission; Chrome makes you turn it on.
- Read and change the profile's bookmarks and history, see recently closed tabs, search with the profile's search engine, download files into Downloads, and sign in to a site in a window of its own (`chrome.identity`).

Extensions are a profile's own: each profile has its own, in `Extensions/` in its folder, and its private windows run none, as Chrome's Incognito windows run none until you allow them (and Lit has no way to). Settings › Extensions lists the profile's, to open one's options or remove it. Lit checks the store for newer versions once they load and every 5 hours.

They run on [electron-chrome-extensions](https://github.com/samuelmaddock/electron-browser-shell/tree/master/packages/electron-chrome-extensions) and Electron, with the rest answered by Lit, so the store's Manifest V3 extensions work: content scripts, storage, scripting, alarms, offscreen documents, the toolbar button with its popup and badge, tabs and windows, right-click items, cookies and notifications, as well as all of the above. What doesn't:

- Tab groups: Lit has none, so an extension finds none and can't make one.
- Signing in to Chrome (`chrome.identity.getAuthToken`), changing proxy or privacy settings, and downloads sent with POST (`chrome.downloads.download` with a method or body).
- `webRequest` listeners can watch requests but not block or change them (Chrome allows that only to extensions a company installs), and `onAuthRequired` never fires, so a password manager can't fill a site's sign-in prompt.
- Manifest V2 extensions, which the store no longer offers.

A sleeping tab is closed as far as extensions know, and opens again as a new tab when it wakes. The first tab of a launch opens before extensions load, so it shows the search box rather than an extension's new tab page. Extensions can't be loaded from a folder, only added from the store.

## Private windows

⇧⌘N (File › New Private Window) opens a private window. It looks a little different: a violet tint, a Private badge in the tab strip, and a note under the search box.

Each private window, its toolbar and popups included, browses in a session of its own, apart from its profile's, kept in memory and never written to disk, so its cookies and site storage are seen by no other window, private or not. It keeps no HTTP cache, not even in memory. Lit keeps nothing from it but the bookmarks you add there:

- No history: its pages are not recorded, and its closed tabs, and the window itself, can't be reopened. Reopen Closed Tab from a private window brings a normal tab of its profile back into a normal window.
- Show All History opens in a normal window of its profile.
- It is left out of the windows reopened at the next launch.
- It never offers to save a password, but can fill the ones its profile has saved.
- Sites start at the default zoom, not the one saved for them, and zooming one there lasts only until the window closes.
- Site permissions: a site you blocked stays blocked (even if you block it while the window is open), and one you allowed asks again. Answers there last only until the window closes.
- Downloads always ask where to save, whatever the Downloads setting, so no site there writes a file you didn't choose. They show only in the window's own Downloads list. Closing the window cancels those still on their way (or waiting in their save dialog) and drops the list; files already saved stay where they were saved.
- It has no Developer Tools (the menu item does nothing there, and the right-click menu has no Inspect Element), since DevTools saves its state to disk; nor Add to Dictionary.

The address bar suggests only bookmarks there, nothing from history, and no searches. Once the window's pages have closed, its session is cleared from memory: cookies, site storage, sign-ins and connections. Ads are blocked as in normal windows, and changes made in Settings are saved.

## Passwords

After you sign in to a site, or change its password there, a row below the address bar offers to save the password (or update the saved one). Never stops Lit asking for that site; × answers no just this time. The offer comes once the sign-in seems to have worked: the next page shows no password field within about two seconds, or the page that stayed lost its own. A change of password on a form without a username updates a saved one only when the old password typed there is that of just one login. It goes when answered, when its tab closes, or with a page opened more than a minute later.

Click a login field, Tab into it or press ↓ in it, and Lit lists the site's saved logins under it, then Manage passwords…, which opens Settings › Passwords. Pick one (or use ↓, ↑ and Enter; Escape closes the list) to fill the username and password. Nothing is filled until you pick, so a page can never read a password you didn't choose. A password is only offered on the exact site it was saved on (its scheme, host and port), in the page itself, not in frames inside it. A sign-in split in two steps gets its username in the first (a field the site marks as a username, or the form's only email field) and its password in the second.

Passwords are saved to `passwords.json` in the app's data folder, each encrypted with a key kept in the macOS Keychain; sites and usernames are not encrypted. A file Lit can't read is kept as `passwords.json.bad`. As Lit is ad-hoc signed, macOS may ask to allow Keychain access again after you rebuild it. Settings shows or copies a password after Touch ID, on a Mac that has it set up.

## Autofill

Lit keeps addresses and credit or debit cards, per profile, to fill forms on any site. Click a field of an address form, Tab into it or press ↓ in it, and Lit lists your saved addresses under it (a card form's, your cards), then Manage addresses… (or cards…), which opens Settings › Autofill. Pick one, as with passwords, and Lit fills its part of the form: the fields of a shipping address, say, and not the billing address or card after it. Every field of that part gets the address's value, over what was there, so two addresses are never mixed: a part of the place the address has nothing for (a flat, say) is emptied, as is anything Lit filled before, while a name, email or phone you typed stays. A card fills its number, name and expiry date the same way. Nothing is filled until you pick, so a page never sees an address or card you didn't choose.

Lit tells what a field is for by the name the site gives it for autofill (`autocomplete="postal-code"`, say), else by its name, label and placeholder, in English and some Chinese and Japanese. It splits a full name into first and last, a street into its lines, and writes an expiry date the way the field asks (04/27, 04 / 2027, 0427, or a month field's 2027-04); in a list, it picks the option for the country, region, month or year however the site writes it (US or United States). A form counts as an address form with three kinds of address field, or one the site marks; as a card form with a card number. A form with a password field is for signing in or up, and gets passwords instead. A card's security code is never filled or saved, and a card is neither listed nor saved on a page without a secure connection (https, or one on this Mac), where someone on the network could read it, nor listed in a form that sends over one. Only forms in the page itself are filled, not those in frames inside it, so a card form a payment service draws in a frame of its own (Stripe's, say) has to be typed into.

When you send a form with an address or card Lit doesn't have, a row below the address bar offers to save it: the card first, then the address once you have answered. A saved card sent with a new expiry date or name is offered to be updated instead. × answers no this time; there is no Never, as one site's form is no reason not to save from another. Nothing is offered from a private window, though its forms can be filled.

Addresses and cards are saved to `autofill.json` in the profile's data folder. A card's number is encrypted with the key in the macOS Keychain, as passwords are; the rest, its last four digits among them, is not. A file Lit can't read is kept as `autofill.json.bad`. On a Mac with Touch ID, Lit asks for it before a card number goes into a page (Settings can turn that off). Settings lists every address and card, to add, change or remove; a card's number can be replaced there but is never shown.

## Passkeys

Lit can't use passkeys yet. macOS shows its passkey sheet (iCloud Keychain, or a phone) only for browsers Apple has given the `com.apple.developer.web-browser.public-key-credential` entitlement, which takes a paid developer account, and Lit is ad-hoc signed. So Lit tells sites it has no passkey support, and refuses a request made anyway, so a site goes on to a password or another way to sign in rather than wait for a sheet that never shows.

USB security keys use the same requests. To use one, turn on Let sites ask for a security key in Settings › Privacy & Security and reopen Lit; Lit shows nothing while a site waits for the key. A request only a passkey on this Mac or a phone could answer is still refused; one either could waits for the key, until the site gives up.

## Ad blocking

Lit blocks ads and trackers (Block ads and trackers in Settings › Privacy & Security). While it does, a shield beside the Settings button shows on web pages; click it for its menu:

- **Stop on This Site** lets the site's ads and trackers through from now on, in every tab, and is remembered as the site's Ads and trackers permission (Allow) in Settings › Privacy & Security, where you can switch it back or remove it. In a private window it lasts until the window closes.
- **Stop on This Site Once** lets them through in this tab until it leaves the site; a reload or a page on the same site keeps it, and other tabs still block.
- **Block Ads on This Site** blocks them again.

Each choice reloads the page, as ads only come or go when a page loads; other tabs on the site change at their next load. The shield is crossed out while blocking is stopped. A site is its scheme, host and port, as for [site permissions](#site-permissions), so `www.example.com` and `example.com` are separate.

## Site permissions

When a site asks to use your camera or microphone, move and zoom your camera, know your location, show notifications, read your clipboard or open another app (a `mailto:` or `zoommtg:` link, say), a row appears below the address bar: "example.com wants to use your camera". Allow or Block is remembered for that site (its scheme, host and port, as in Chrome), in `permissions.json` in the app's data folder, so it is not asked again; × answers no just this time. Opening apps is remembered per kind of link, so a site allowed to open `mailto:` links still asks before `zoommtg:` ones. A request for both camera and microphone only asks about the one you have not answered yet. The question belongs to the tab that asked: switching tabs hides it until you come back, and leaving the page drops it. Only the page in the address bar can ask, and a frame from the same site for its camera and microphone (asked as the site); frames from other sites, and local files, are refused. A redirect to another app is asked as the site that redirected, not the page whose link led there, and refused from a frame or a service worker. A tab asks about one kind of app link at a time, and refuses others until you answer; Allow opens only the link you answered. A change in Settings applies the next time a site asks, so reload a page to stop a camera or microphone it is already using. Other permissions, such as full screen, keep Electron's default and are allowed.

Electron has no "not asked yet" state, so before you answer, a site that only checks (rather than asks) sees the permission as blocked.

## Screen sharing

When a site such as Meet or Zoom wants to share your screen, a picker asks what it gets: one of your other tabs (with its sound, if the site wants it and you leave that on), a window or a whole screen. It is asked every time, and nothing is shared until you pick; Cancel, Escape, switching tabs or leaving the page refuses. Only the tab on show can ask, for its page or a frame from the same site. Tabs listed are those of the same profile, or of the same private window. Stop sharing from the site, or by closing its tab.

Windows and screens need macOS's permission: turn Lit on under System Settings › Privacy & Security › Screen & System Audio Recording (the picker has a button that opens it), then reopen Lit. Tabs don't need it. A newly installed build of Lit may have to be given it again, as the app is ad-hoc signed. The sound of a window or screen can't be shared.

A page that gets around the picker's choice, through Chromium's old `chromeMediaSource` constraint, is stopped, and shows as crashed.

## Signing in

When a server, or a proxy set on this computer, asks for a username and password itself (HTTP authentication) rather than on its page, a row appears below the address bar with fields for them. It names the host that asks, as Chromium reports it, never the words the server sends with the request, and warns when the connection isn't encrypted (for a proxy, that it may not be). Cancel, or Escape, shows the server's own response; a wrong username or password asks again.

A page that asks while it opens is shown only once you answer: until then its address is in the address bar, and the page it would replace is hidden. What a page loads (its frames, images and requests) can ask only for the page's own site (its scheme, host and port); other sites are refused, and so get no say in what you are asked while you are on the page. A proxy may always ask. Requests that the same answer fits are asked once. Requests outside a tab, such as a download or a service worker's, are refused.

The question belongs to the tab that asked: switching tabs hides it and clears what was typed, and leaving or closing the page drops it. Chromium keeps the answer in memory until Lit quits (a private window's, until it closes), apart from every other profile and private window. Lit itself neither saves nor logs it.

## History

⌘Y opens History as a popup over the window: every page visited, newest first and grouped by day, saved to `history.json` in the app's data folder (the newest 5,000 pages). Laid out like Settings, its sidebar searches it and jumps to Today, Yesterday, the Past Week, the Past Month or Older, each with how many pages it has (or matches), and follows the one in view.

Like other browsers, History holds the pages you landed on, not every address a page passed through. A page is recorded once its tab stops loading, so redirects and addresses a page swaps while it loads never show, and a page you leave or close before it finishes loading is recorded then. A page that moves on by itself within 5 seconds of loading (loading another page, or replacing its own address), without you clicking, typing or scrolling on it, is redirecting, and takes its visit with it; a web app adding an address (`history.pushState`) keeps both. Moving within a page (`#section`) is not a new visit, and neither is a tab reopened, restored or duplicated.

Typing in the address bar lists up to six pages whose title or address contains every word typed: bookmarks first, then visited pages, addresses that start with what was typed first within each. Below them, marked with a magnifier, come up to four searches your search engine suggests, once it answers. ↓ and ↑ move through them, putting the page's address (or the search) in the field, so Enter opens it (a search is searched for, even one that looks like an address); click one to open it, and Escape closes the list. To suggest searches, Lit sends what you type to the search engine as you type it, without its cookies; never an address, nor a single word with an address's punctuation (`/`, `?`, `:`, `@`, `#` before more) or ending like a domain (`intranet/reset?token=…`, `localhost:3000`, `me@example.com`, `node.js`), and never from a private window. Turn it off with Suggest searches as you type in Settings › Search.

## Downloads

Once a file starts downloading, a button appears at the right of the tab strip, in every window. While downloads are on their way, a ring around its arrow fills with their combined progress (or spins while a size is unknown). Click it, or press ⌥⌘L, to see the list: each download with its progress, size and time left, a button to cancel it, and, once finished, Show in Finder. Clear removes the finished ones, and the button goes away when the list is empty. The list lasts until Lit quits.

## Pages that fail or crash

A page that can't load, or crashes, shows what went wrong in its place, with the error's code and buttons to try again (or reload) and go back. The address bar keeps the address that failed, and Reload tries it again. A page that couldn't load is not added to History. Trying again never sends a form a second time: a page that came from one opens its address without it.

That covers an address that can't be found or reached, being offline, a site that redirects forever or sends nothing, a certificate Lit doesn't trust (there is no way past that one), a missing file, and a site answering with an HTTP error and an empty page. A page that breaks off halfway keeps what it has shown, and a site's own error page shows as it is. Text that only looks like an address, such as `example.com:99999`, is searched instead.

## Default browser

Settings › Default Browser makes Lit the Mac's default browser (macOS asks you to confirm), so links clicked in other apps open in Lit. HTML and PDF files keep the app they open with; Lit is in Finder’s Open With for them. It needs the installed app (`npm run app`); run from source, it is unavailable. Web links, HTML and PDF files from other apps open in a new tab of the window used last, or in a new window, as Settings says; in the profile used last, and never in a private window.

## Right-click menus

Right-clicking a page shows what fits the spot: a link can be opened in a new tab, saved or copied; an image, video or audio can be saved or have its address copied, and opened in a new tab when it has a web address (an image can also be copied, and a video taken into picture in picture or back); selected text can be copied or searched with your search engine; a text field gets spelling suggestions and Undo, Cut, Copy, Paste and Select All. Anywhere else the menu has Back, Forward, Reload and Print. Every page menu ends with Inspect Element, except in a private window.

New tabs from the menu follow the Tabs settings like ⌘-clicked links: they open next to their page, in the background unless Lit is set to switch to them. Save follows the Downloads setting. Only web (http and https) links can be opened or saved from the menu.

Right-clicking a tab offers Reload, Duplicate (which keeps the tab's back and forward history), Mute Tab or Unmute Tab, Close Tab, Close Other Tabs and Close Tabs to the Right. Duplicate Tab, Mute or Unmute Tab, Close Other Tabs and Close Tabs to the Right are also in the File menu. The address bar, the text fields in Settings and the History search get the editing items.

## Agent sidebar

⌥⌘A (View › Show Agent Sidebar), or the sparkle button at the right of the tab strip, opens a sidebar at the window's right where you chat with Claude Code or Codex, as installed on your Mac, with your own sign-in, settings, tools and MCP servers. Its head names the agent and how it is (Ready, Answering, Signed out); click it, or the model under the message field, to pick another agent and model. Each window keeps its own conversation with each agent, so switching agents and back loses nothing, and the pencil button starts a new one. Enter sends, ⇧Enter starts a new line, and the send button turns into Stop while the agent answers (Enter then leaves what you typed for later). Replies stream in as Markdown, with a line for each thing the agent does (a command it ran, a file it read, a page it opened); links in them open as tabs.

The model the agent answers with shows in the message field, at the right, beside send; click it to open the model picker. Its left side lists the agents, each with its dot (green when it is ready, amber when it needs signing in), and its right side the models of the one picked there; picking a model chooses its agent too. Claude Code offers its aliases (Fable, Opus, Sonnet, Haiku), each the latest of its kind (on some plans Fable bills to usage credits, and as each message runs `claude -p`, Claude Code doesn't ask first, so the picker says so under it), and Codex the models it lists itself (`codex debug models`). Default leaves the choice to the agent, as set in its own settings. Type to search them, or type any model's full name and pick Use “…”; ↑ and ↓ move, ↩ or ⌘1 to ⌘9 picks, ⇥ goes to the next agent, and Esc closes it. Under them, Browse and Offline turn browsing on and off, and Settings opens Settings › Agents. The choice is the profile's, for each agent, and takes effect with your next message, in a conversation already going too.

Under the message field are the folder the agent works in (click it for Settings › Agents) and whether it can browse for you (click it to turn that on or off).

There is nothing to set up for an agent that already works in Terminal. Lit finds it on the PATH your login shell sets, or in the usual places (`~/.local/bin`, Homebrew, npm's global folder), and asks whether it is signed in. It runs with the environment your shell sets up too, so an API key or other setting you export there works as it does in Terminal. If it isn't installed, or isn't signed in, the sidebar says so, and Set Up in Terminal opens Terminal on a short script that installs it if need be (each with its own installer, which needs nothing else) and signs you in. Come back to Lit when it is done; the sidebar looks again as the window comes to the front, or with Check Again.

Each message runs the agent once, non-interactively (`claude -p`, `codex exec`), resuming the conversation's session, in the Working folder (your home folder by default) set in Settings › Agents. So it can do there what its own settings allow without asking, and nothing that needs asking. To ask about the page you are on, click the paperclip in the message field (a suggestion about this page, which fills in the field, adds it too): its title and address show over what you type, × leaves it out, and your next message then tells the agent both, and says so under it. Nothing about your tabs goes otherwise. It can also browse for you, with Lit's [browser tools](#agents): its tabs open in the window, beside the chat, signed in to sites as the window's profile, marked as its own with Stop in the strip, under the same limits as other agents (none of your other tabs, passwords, addresses or cards). Once it answers they are your tabs, so in a later message it opens the page again. Lit doesn't ask before it browses, as you started it, and doesn't need Allow agents to control Lit: each run reaches Lit through a socket of its own, in a new folder only your user can open, removed when the run ends. Turn browsing off under the message field, in the model picker, or in Settings › Agents; its runs then can't use Lit at all, even if you [added Lit to the agent](#setting-up-an-agent) yourself. The agent sidebar isn't in private windows, as the agents keep a history of each conversation.

## Agents

Coding agents on your Mac (Claude Code, Codex, T3 Code, or any other that speaks [MCP](https://modelcontextprotocol.io)) can use Lit to do things on the web for you, signed in to sites as one of your profiles. Those you chat with in the [agent sidebar](#agent-sidebar) can at once. For others, turn on Allow agents to control Lit in Settings › Agents (off by default), then [set up your agent](#setting-up-an-agent).

The first time an agent uses Lit, Lit comes to the front and asks whether to allow it, and as which profile (with one profile, just Allow or Don’t Allow). It remembers the answer for that agent, by the name the agent’s harness gives, in `agents.json` in the app’s data folder. The agent then works in a window of its own, which opens without taking focus from where you are: each of its tabs wears a dot of the accent color on its icon and a ring, and the strip says which agent is using Lit, with a Stop button. Tabs its pages open are its tabs too (one its action opened becomes the tab it works in; which tab you look at doesn’t change that), and links from other apps open in your windows, not its. Stop disconnects the agent (and any other session of the same agent) and forgets that it was allowed, so it asks again next time; its tabs stay, as your own, as they do when the agent disconnects by itself. Closing its window disconnects it too, without forgetting, and turning the setting off disconnects every agent.

An agent can’t use your other tabs or windows, private windows, Lit’s own pages or anything but web (http and https) pages, even in its own tab, and never sees or fills your saved passwords, addresses or cards: the list of them under login, address and card fields doesn’t show in its tabs, and password fields read as dots. It can’t copy, cut or paste, as the clipboard is yours, or run scripts in pages, and pages in its tabs can’t write to it through the clipboard API. Its tabs are refused what sites ask for in Lit’s permission prompts (the clipboard, camera, microphone, location, notifications, sharing your screen, opening other apps), even on sites you allowed, so nothing of yours reaches the agent through the page. Pages in them can’t go full screen, which would hide Stop. The profile’s extensions still run in its tabs, as in your others, so pick a profile whose password manager extension doesn’t fill pages by itself. Its tabs never go to sleep while it works in them.

| Tool | What it does |
| --- | --- |
| `tabs` | Lists the agent’s tabs; picks (`select`) or closes (`close`) one by its id, leaving its window’s last tab on a blank page so the window stays |
| `open` | Opens a new tab on an address (or a search with the profile’s engine) and makes it current |
| `navigate` | Loads an address in the current tab |
| `snapshot` | The page as an accessibility tree, as Playwright MCP gives it: each element’s role, name and state, with a ref such as `e12`, and where each link goes; a long page is cut, and `from` reads on from a line |
| `click` | Clicks an element, by ref, in its middle once it is in view; refused, saying what is in the way, if something covers it |
| `type` | Replaces a field’s text, by ref, or picks the option of a select; `submit` presses Enter after (for a select, submits its form) |
| `press` | Presses a key (`Enter`, `Shift+Tab`, `Meta+a`) on an element, by ref, or on whatever has focus |
| `screenshot` | A PNG of what the current tab shows |

`open`, `navigate` and the actions answer the page’s snapshot once a load they started has finished, and an action that opens a tab answers that tab’s. Refs hold until the next snapshot.

### Setting up an agent

While the setting is on, Lit listens on a Unix socket, `agent.sock` in its data folder (`~/Library/Application Support/Lit`), which only your user can open, and never on a network port. An agent reaches it through a small bridge script that ships inside the app. The bridge runs on Lit’s own binary in Node mode, so no separate Node is needed; register it with your agent as an MCP server:

Claude Code, for all your projects:

```sh
claude mcp add --scope user lit -e ELECTRON_RUN_AS_NODE=1 -- /Applications/Lit.app/Contents/MacOS/Lit /Applications/Lit.app/Contents/Resources/agent-bridge.js
```

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.lit]
command = "/Applications/Lit.app/Contents/MacOS/Lit"
args = ["/Applications/Lit.app/Contents/Resources/agent-bridge.js"]
env = { ELECTRON_RUN_AS_NODE = "1" }
```

T3 Code: add an MCP server for its agents named `lit`, with the same command, arguments and `ELECTRON_RUN_AS_NODE=1` in its environment (or ask a T3 Code agent to add it).

Lit must be open, with the setting on, when the agent starts. Otherwise the bridge answers that it isn’t and the agent shows Lit’s server as failed; reconnect it once Lit is ready (in Claude Code, with `/mcp`). Running Lit from source, the bridge is `src/agent-bridge.js`, run on the Electron in `node_modules`; `LIT_AGENT_SOCKET` points it at another socket.

The socket keeps other users of the Mac out, but any program running as you could connect and give any name, as such a program could already read your files. The name Lit asks about is the one the agent gives.

## Settings

⌘, or the button at the right of the tab strip opens Settings as a popup over the window. Changes save right away, to `settings.json` in the profile's folder (see [Profiles](#profiles)). Type in the search field to find settings in any section by their name, description, options or shortcut, and change them right there; click a section's title to open it. Escape clears the search.

The sidebar has two groups. Profile sections are the window's profile's own, so each profile can set them apart (with more than one profile, the group's label names it); Choose a profile for new windows and Let sites ask for a security key, which Lit reads before any profile is open, are the same for every profile, and say so. General sections are shared by every profile, though Import brings things into the window's profile. Settings that were shared before they became each profile's own (those under Tabs, opening links from other apps, and quick search) start, in every profile, with what they were.

Profile:

- **Search:** search engine (Google, DuckDuckGo or Bing), whether the address bar suggests bookmarks and pages from history, and whether it suggests searches from the search engine (on by default). Under Quick search, turn [quick search](#quick-search) shortcuts on or off, and the character that starts them (`!`, `@`, `#`, `:` or `/`), and every site with its shortcuts, to change, turn off, or add your own.
- **New Tab Page:** what new tabs open (the search box, or an extension's new tab page if one has one, or an address or search), a background image behind the new tab's search box (choose a PNG, JPEG, GIF, WebP or AVIF up to 20 MB; Lit keeps a copy in the profile's data folder, so the original can move, and its private windows show it too), and whether new tabs show your [shortcuts](#new-tab-shortcuts) (on by default).
- **Appearance:** under Theme, the mode (System, the default, follows macOS; or Light or Dark), which sites that offer both follow too, and the accent color used for focus, switches, buttons and progress (Orange, the default, Red, Pink, Purple, Blue, Teal, Green, Yellow, Graphite for black or white, or any color from the picker); both are the same for every profile. Under Toolbar, whether the back, forward and reload buttons show, whether the address bar shows full addresses, and whether the bookmark bar shows; under Pages, whether pages are framed (on by default: each page, and the new tab's search box, sits in a card with rounded corners a little in from the window's edges; off, pages reach the edges), and the page zoom for sites you have not zoomed.
- **Tabs:** under Opening tabs, where ⌘T puts new tabs (the + button always adds one at the end) whether ⌘-clicked links come to the front, and, when they don't, whether a note says they opened (on by default); under Layout, vertical tabs (off by default: tabs in a sidebar down the window's left instead of across the top), whether that sidebar shows (on by default; ⌘B) and how wide it is (set by dragging its edge, with a button to reset it to 220), and whether tabs show a speaker while they play sound or are muted; under Background tabs, whether a video playing with sound goes into picture in picture when you leave its tab (on by default), and when tabs out of sight go to sleep (after 15 or 30 minutes, the default, 1 or 2 hours, or never); under Closing and reopening, whether the last window stays open with a new tab when you close its last tab (off by default; other windows always close with their last tab), how many closed tabs Reopen Closed Tab remembers (10, 25, 50 or 100; a closed window counts each of its tabs, and one bigger than the limit keeps the tabs around its active one), and whether Lit reopens the windows and tabs from last time.
- **Downloads:** ask where to save, or save straight to Downloads.
- **Passwords:** whether Lit offers to save passwords, and whether it suggests saved ones in login fields. Also lists the saved ones, to show, copy or remove, and the sites never asked about, to ask again.
- **Autofill:** save and fill addresses, save and fill cards (both on by default), and use Touch ID to fill cards (on by default). Also lists the saved [addresses and cards](#autofill), to add, change or remove.
- **Privacy & Security:** under History, save history (pages visited and closed tabs; when off, nothing new is saved, closed tabs are forgotten, Reopen Closed Tab does nothing, and windows reopened at launch keep only each tab's page, not its back and forward history or what was typed into it); under Tracking, block ads and trackers (on by default, with Ghostery's prebuilt lists, downloaded the first time it is on, saved to `adblock.bin` in the app's data folder and refreshed when a week old; a saved copy is blocking before any tab loads, and a change shows or hides ads on open pages once they are reloaded; see [Ad blocking](#ad-blocking) to stop it on one site) and send Do Not Track and Global Privacy Control; under Sites, let sites ask to share your screen (on by default; when off they are refused), let sites ask for a USB security key (off by default, from the next time Lit opens; see [Passkeys](#passkeys)), and the site permissions you have given: switch each between Allow and Block, or remove it so the site is asked again.
- **Agents:** under Sidebar, for the [agent sidebar](#agent-sidebar): which agent new windows chat with (Claude Code, the default, or Codex; the sidebar changes it too), the model each answers with (an alias or full name; empty, the default, for the agent's own; the sidebar's model picker changes it too), whether agents may browse for you (on by default; the sidebar turns it on and off too), and the working folder they run in (empty for your home folder; `~` works). Under Other agents, allow coding agents to control Lit (off by default, and the same for every profile; see [Agents](#agents)).
- **Cookies:** every cookie sites saved in the profile, by domain (accounts.google.com next to google.com). Filter the domains by name, open one to see each cookie's name, value (the first 200 characters), path and when it expires, and remove one cookie, a domain's, or, after asking, every one. A cookie an embedded frame keeps apart for each site it is on shows once, with how many copies, and removing it removes them all. Removing a site's cookies signs you out of it. Settings reads them again each time it opens; a private window's own cookies are not listed, and go when it closes.
- **Extensions:** the profile's [extensions](#extensions), to open one's options, change its keyboard shortcuts (kept in `extension-shortcuts.json` in the profile's folder) or remove it, and a button that opens the Chrome Web Store.
- **Default Browser:** whether links from other apps open in a new tab or a new window, and a button to make Lit the default browser.
- **Profiles:** whether a new window asks which profile to open, from New Window or when Lit opens with no windows (on by default; only with more than one profile), and the profiles themselves, to add, rename, recolor, open and delete.

General:

- **Keyboard Shortcuts:** every shortcut in the table above except ⌘1–9 and the ⇧⌘[ / ⇧⌘] and ⌘+ alternates, plus Duplicate Tab, Mute or Unmute Tab, Close Tabs to the Right, Remove from Split View, New Profile and Extensions, which have none until you set one. Click a shortcut and press the new keys; Escape cancels and Delete removes it. Lit refuses a shortcut another command already uses.
- **Import:** import from another browser into the window's profile: Chrome, Arc, Brave, Microsoft Edge, Opera, Vivaldi and Chromium, Firefox, and Safari. Import… lists each of their profiles that has anything, the browser used last first and picked; pick one, then which of its bookmarks, history and saved passwords to bring, each with how much there is, and how far back to go in history (the past week, month or 3 months, or all of it). Lit keeps 5,000 pages and never drops its own for another browser's, so imported pages, newest first, fill only the room left. A page in both histories keeps the later visit. Importing again adds only what is new. History is offered only while Save history is on.
  - Bookmarks: the other browser's bookmark bar goes on Lit's, each of its folders (with everything inside, however deep) into a Lit folder of the same name, and its other places into a folder each: Other and Mobile bookmarks (and, from Firefox, the Bookmarks Menu). Chrome's come from both the profile and its Google account. Arc's are its sidebar: Favorites go on the bar, and each space's pinned tabs into a folder named after the space. Safari's Favorites go on the bar, and its Bookmarks Menu, Reading List and other folders into a folder each.
  - Passwords: Lit encrypts them with its own key, keeps any login it already has for the same site and username, and won't offer to save passwords on sites the other browser was told never to. Those built on Chromium need their key from the Keychain (Chrome Safe Storage and the like), so macOS asks whether Lit may read it, but only when there are logins Lit doesn't have. Firefox's key is in its profile, so it doesn't ask, but a Firefox Primary Password keeps them locked. Safari keeps its passwords in the Passwords app, where Lit can't read them.
  - Safari: macOS lets an app read Safari's files only with Full Disk Access. Without it, Import… says so, with a button that opens System Settings › Privacy & Security › Full Disk Access; turn on Lit there and reopen it. Its history is that of Safari's default profile.

## Run

```sh
npm install
npm start
```

For development, `npm run dev` restarts the app whenever a file in `src/` changes (Node's built-in `--watch`, no extra tools). `npm test` runs the unit tests in `test/` with Node's built-in test runner. `npm run test:e2e` runs the smoke tests in `e2e/smoke.js`: Lit itself, hidden, with a fresh data folder, driven through its toolbar and menu against pages from a local server (about 10 seconds; `npm run test:e2e -- <words>` runs only the tests whose names have them).

Run any other way from source (`npx electron .`, or a script that loads `src/main.js`), Lit stays hidden (`src/quiet.js`) so agents can test it without interrupting you: no Dock icon, no windows on screen, and it never takes focus. Pages still draw, take `sendInputEvent` and can be captured with `capturePage`. Set `LIT_FOREGROUND=1` for what needs a real window: focus (`isFocused`), full screen, or `screencapture`.

## Build the Mac app

```sh
npm run app
```

This builds `Lit.app` with [electron-builder](https://www.electron.build/) and installs it into `/Applications`, quitting and replacing any older copy. Run it again whenever you want the installed app updated. `npm run build` only builds, into `out/`.

The app is ad-hoc signed, which is enough to run it on this Mac. Sharing it with others will need a Developer ID certificate and notarization.

## Icon

The icon is a small white-hot flame whose glow lights its tile. Its source is `build/icon.svg`; after editing it, render `build/icon.png` (1024×1024) with `npx electron scripts/render-icon.js build/icon.svg build/icon.png`, which draws it in a hidden window. Then run `npm run app`; electron-builder turns the PNG into the `.icns` file. `npm start` shows the same icon in the Dock.

## How it works

- `src/main.js` starts Lit and wires its parts together: it opens the profiles and the profile picker, saves the open windows, remembers closed tabs, applies settings, and hands each module the others it needs. `src/window.js` opens windows and gives each tab its own Chromium `WebContentsView` under the toolbar in its profile's session (in a private window, in that window's in-memory session, from `session.fromPartition`); only the active tab's view is shown. It owns the tab list and sends it to the toolbar whenever it changes. The application menu (`src/app-menu.js`) holds every shortcut, so they work whether the toolbar or a page has focus. `src/messages.js` answers what Lit's own pages ask main through `src/preload.js`.
- Beside each window, `src/fill-list.js` shows the list of logins, addresses and cards under a field, `src/suggestion-list.js` the address bar's suggestions, `src/share-picker.js` the screen sharing picker, and `src/bookmark-popup.js` the Bookmarks popup and the bookmark and shortcut right-click menus. `src/sessions.js` sets up each profile's session and private windows' sessions, `src/profile-data.js` saves a profile's history, bookmarks, shortcuts, passwords and addresses and tells its windows, `src/keychain.js` encrypts with the key Lit keeps in the macOS Keychain, `src/frames.js` runs scripts in a page's frames, `src/site-cookies.js` lists and removes sites' cookies for Settings, `src/browser-import.js` imports from other browsers, and `src/default-browser.js` checks and makes Lit the default browser.
- `src/tab.js` is one tab and the page in it: loading, failing and crashing, the back/forward list and the visits it records, sleeping and waking, zoom, find, full screen, and what the page asks (permission and sign-in prompts, the offer to save a password). `createWindow` in `src/window.js` makes one per tab and keeps the window's side: which tab is active, where pages go, split view, popups and the lists laid over pages. A tab reaches its window only through the small `host` the window gives it, so `test/tab.test.js` runs it against stand-ins for its page and window; `e2e/smoke.js` checks the whole app.
- `src/index.html` is the toolbar: the tab strip (also the window's title bar), the back, forward and reload buttons, the address bar and the find field. With vertical tabs the same tab list is laid out down a sidebar, and main starts the pages right of it. When the active tab has not loaded anything, the address bar fills the window as the centered search box and the tab's page view stays hidden. In split view main lays the pages over cards the toolbar draws, and the toolbar draws the dividers and the ring in the gaps around them. While a tab is dragged from the strip, main lays `src/drop.html`, a clear view, over the pages to take the drop and show where the tab would land.
- `src/preload.js` is the bridge between Lit's own pages (the toolbar, the address bar's suggestions, the command palette, and the Settings, History, Downloads, Bookmarks and screen sharing popups) and the main process.
- `src/profiles.js` keeps the list of profiles and says where each one's files and session are; main opens each as an object holding its session, settings, history, bookmarks and the rest, and gives every window one.
- `src/settings.js` lists every setting, grouped in sections (each a profile's own or shared), with its type and default; it also loads, checks and saves them. `src/settings.html` is the Settings popup, drawn entirely from that list, so a new setting only needs an entry there (plus a control in `settings.html` if it brings a new type). Each window shows the popup in its own transparent view over the tabs. While a shortcut is recorded, main passes the key presses to it instead of the menu.
- `src/shortcuts.js` turns key presses into Electron accelerators, checks them, and labels them (⇧⌘W). `src/downloads.js` picks a free file name in Downloads and words each download's progress and size; `src/download-list.js` follows each download from `will-download` to `done`, keeping this run's list (and the downloads extensions start), and `src/downloads.html` is the Downloads popup, a panel hanging from the toolbar button in the same kind of transparent view as Settings. `src/find.js` holds each tab's find state; main runs the searches with Chromium's `findInPage` and sends the counts to the toolbar with the tabs. `src/zoom.js` holds the zoom steps and loads and saves each site's zoom. `src/pip.js` is the script Lit runs in each frame of a page for picture in picture, in a world of its own apart from the page's scripts (through the frame's `src/page.js`), and picks the video; the tab asks every frame and tries their videos best first. `src/permissions.js` decides which permission requests Lit asks about and keeps each site's answers; `src/permission-requests.js` answers Chromium's permission requests and checks from them, or has the tab that asked queue a prompt, which moves its page down while the toolbar shows it. `src/signin.js` decides which of Electron's `login` events Lit asks about and words the prompt; main queues those the same way, and the toolbar sends back what was typed. `src/share.html` is the screen sharing picker and `src/share.js` lists what it offers; main answers the site's request with the choice, which `src/permission-requests.js` grants.
- Closed tabs and windows go on a list in `src/main.js`, each with its `navigationHistory` entries, which Reopen Closed Tab restores. `src/session.js` loads and saves the open windows in the same shape, for the next launch. `src/history.js` keeps the pages visited (one entry per address) and finds the address bar's suggestions; main decides which navigations count as visits. `src/history.html` is the History popup, shown the same way as Settings. `src/bookmarks.js` keeps the bookmarks and their folders; the toolbar draws the bar, and `src/bookmarks.html` is the Bookmarks popup, which lists a folder (or what doesn't fit the bar) and holds the form that edits a bookmark. `src/tiles.js` keeps the new tab's shortcuts, bookmarks without folders; the toolbar draws them on home, and the Bookmarks popup's form, without its folder, edits them. `src/icons.js` fetches a site's icon for its bookmarks and shortcuts, and for a new shortcut the start of the site's home page, up to its `<head>`'s end, where its icons are named. `src/search-suggestions.js` builds the search engine's suggestions request and reads its answer; main fetches it after the pages are listed and adds the searches at the end. `src/suggestions.html` is the suggestions list, in a view of its own laid over the page under the address field, since the toolbar's page ends above the tabs; the toolbar keeps focus and handles the keys.
- `src/adblock.js` blocks ads and trackers with Ghostery's engine (`@ghostery/adblocker-electron`) in each profile's session (and its private windows'), all sharing one engine: it reads the engine saved in `adblock.bin`, or builds one from freshly downloaded lists, and switches each session on and off with its profile's setting.
- `src/passwords.js` keeps a profile's saved logins and decides when to offer saving one; main encrypts and decrypts them, and is the only place a password is until someone picks it. `src/chrome.js` (Chrome and the browsers built on Chromium), `src/firefox.js` and `src/safari.js` read another browser's bookmarks, history and passwords (SQLite, from a copy when the browser holds it locked, with Node's built-in `node:sqlite`; Firefox's passwords decrypted with the key in its `key4.db`, and Safari's bookmarks from a binary property list), and `src/import.js` merges them into a Lit profile's; main asks for keys and saves the result. `src/page.js` runs in every web page's top frame, apart from the page's scripts, to notice sign-ins and login fields and fill the login picked. `src/autofill.js` keeps a profile's addresses and cards (main encrypts card numbers) and decides which one a form sent is worth offering to save; `src/forms.js` runs beside `page.js` to tell what each field of a form is for, fill the address or card picked, and say what a form sent held. `src/fill.html` is the list under a login, address or card field.
- `src/passkeys.js` runs in every web page and the frames inside it and refuses passkey requests. Unless Let sites ask for a security key is on, main also runs Chromium without `PublicKeyCredential`, and Electron's `platformPasskeys`, which macOS refuses for want of the entitlement, fails any request made anyway (except in frames from another site than their page's). With it on, `passkeys.js` refuses only requests no key could answer.
- `src/extensions.js` says what Settings lists of an extension, which icon it shows, and what Lit warns an extension could do before adding it or an update that asks for more; and puts Chrome's permission checks around the library's handlers and events (`guard`), which leave them out. `src/profile-extensions.js` sets up each profile's session with `electron-chrome-web-store` (adding from the store, loading at launch, updating; it catches an update as it loads, to ask about more permissions) and `electron-chrome-extensions` (the `chrome.*` APIs Electron lacks), whose callbacks open, switch to and close Lit's tabs and windows; each window gives it its pages as tabs and says which is active. The toolbar asks the library for the buttons through its own messages and draws them. `src/extension-apis.js` runs in extensions' pages and service workers, twice: before the library's preload, adding the APIs it doesn't know (`bookmarks`, `history`, `sidePanel`, `userScripts` and others, and `declarativeNetRequest` in Electron's place), and after it, mending its own (and making `browser` the same as `chrome`). Their calls reach main through the library's router: `src/extension-host.js` answers most from Lit's tabs, bookmarks, history, downloads and toolbar; `src/extension-requests.js` keeps each extension's `declarativeNetRequest` rules (matched by `src/dnr.js`) and tells extensions of requests; `src/extension-scripts.js` keeps their user scripts, which `src/user-scripts.js`, a preload in the profile's pages, asks for as each frame starts. `src/patterns.js` matches the globs and regular expressions extensions write without backtracking (regular expressions with RE2, as Chrome does; `dnr.js` builds its URL filters on its globs), so none can stall Lit's main process. `src/requests.js` gives each session's requests to Lit's handlers in turn (ad blocking, Do Not Track, extensions), as Electron takes one per event, and taking one turns off its own extension request handling.
- `src/agents.js` lets coding agents drive Lit: while the setting is on, it listens on `agent.sock` (mode 0600) in the data folder, gives each connection an MCP session (`src/mcp.js`, JSON-RPC one message per line), asks the person on an agent's first tool call and keeps the answer in `agents.json`, and opens the agent's window, whose tabs `src/window.js` and `src/tab.js` mark as the agent's. `src/browser-tools.js` holds the tools themselves, apart from where an agent connects, so an agent inside Lit can use them too: they drive a tab's page in Lit's own process through its DevTools protocol (`webContents.debugger`: the accessibility tree, DOM, input events) and `capturePage`, with no debugging port. `src/snapshot.js` writes the accessibility tree as the outline agents read, with a ref for each element. `src/agent-bridge.js` is the stdio MCP server a harness runs, which only passes lines to and from the socket; electron-builder copies it into the app's `Resources`. `openDoor` gives an agent the [agent sidebar](#agent-sidebar) started a socket of its own for one run, its connections let in to the sidebar's window as its profile.
- The agent sidebar is `src/chat.html`, a view at the right of the window's pages that `src/chat-panel.js` looks after: it keeps the window's conversation with each agent and runs them. `src/chat.js` runs an agent once (`claude -p --output-format stream-json`, `codex exec --json`, with `--model=` when one is chosen) and reads its stream into what the sidebar draws, handing it Lit's bridge as an MCP server pointed at the run's own socket; `src/agent-setup.js` reads the login shell's environment, finds the agents on its PATH, asks whether they are signed in and which models they offer, and writes the script Set Up in Terminal opens.
- `src/errors.js` words the page shown for a failed load, an empty HTTP error or a crash. Main notices each and hides the tab's view, and the toolbar draws the error page in the space under it.
- `src/commands.js` builds the command palette's list from the application menu, the window's tabs and the settings, and matches what is typed; main runs the command picked (a menu item as if clicked in the menu), and `src/palette.html` only draws them.
- `src/menus.js` decides what each right-click menu holds, for a page (from Chromium's context-menu details) and for a tab; main turns those items into native menus and runs what is chosen.
- `src/quicksearch.js` lists the quick search sites, with each profile's changes and own sites, and turns a shortcut and search into the site's address, and a half-typed shortcut into the sites it could be; main tries it before `src/url.js`, and the toolbar draws a typed shortcut as its site's chip. `src/url.js` turns typed text into a URL or a search with the chosen engine, and splits a page's address into the parts the address bar draws; `src/tabs.js` holds the tab and window rules (which tab to show after closing one, next/previous, ⌘1–9, how many closed tabs to remember, where one reopens, whether a window is still on screen, where tabs show, what Show Tab Sidebar changes, how split view lays out its rows and columns of tabs and where a dragged tab lands in it, and which tabs may go to sleep). Main puts them to sleep by closing their page and gives them a new one when shown. `url.js`, `quicksearch.js`, `tabs.js`, `menus.js`, `commands.js`, `settings.js`, `history.js`, `bookmarks.js`, `tiles.js`, `session.js`, `shortcuts.js`, `downloads.js`, `find.js`, `zoom.js`, `permissions.js`, `passwords.js`, `autofill.js`, `page.js` and `forms.js` (their choice of fields), `share.js`, `signin.js`, `passkeys.js`, `errors.js`, `profiles.js`, `import.js`, `chrome.js`, `firefox.js`, `safari.js`, `requests.js`, `dnr.js`, `extension-host.js` (its conversions), `extension-scripts.js` (its matching), `patterns.js`, `icons.js` (with a stand-in session), `adblock.js` (with the engine replaced), `mcp.js`, `snapshot.js`, `browser-tools.js` (with stand-in pages), `chat.js` (with a stand-in for its processes) and `agent-setup.js` (with stand-ins for the shell and the agents) are plain Node, tested in `test/`. So are main's parts that don't open windows themselves: `agents.js` (over a real socket), `sessions.js`, `profile-data.js`, `frames.js`, `site-cookies.js`, `browser-import.js`, `default-browser.js`, `app-menu.js` and `messages.js`, and the window's `fill-list.js`, `suggestion-list.js`, `share-picker.js` and `bookmark-popup.js`, all with stand-ins for Electron (`test/fake-window.js`).
