# Online multiplayer

English | [中文](multiplayer.zh.md)

A game made with WASD Engine can go online in two ways: player-hosted, where one player's game hosts the others for free, or on a dedicated server that WASD Engine runs. Each paid plan includes one dedicated server, and you can add others for a monthly price. Ask the agent, for example "make this game multiplayer for up to 8 friends", and it explains both modes and their costs before it changes anything. A game can switch modes later without rewriting its multiplayer code.

## Choose a mode

| | Player-hosted | Dedicated server |
|---|---|---|
| Cost | Free | One included with Pro, Max, and Ultra; others have a monthly price, by size |
| Where the game runs | In one player's game, in a browser tab or a desktop build | On a WASD Engine server in Oregon, which sleeps while nobody plays and wakes when someone joins |
| Players | 2 to 8 play well, 16 at most | From about 10 to about 100 at once, by size |
| When everyone leaves | The session ends | The world is saved and waits for the next player |
| Cheating | The host can cheat | The server decides what happens |
| Players' IP addresses | Visible to the other players unless the connection is relayed | Hidden from the other players |

In both modes, every player signs in with a WASD Engine account before joining.

## Player-hosted games

One player hosts a lobby, and friends join it with a 6-letter code or pick it from the list of public lobbies. WASD Engine introduces the players to each other and relays the connection for players whose networks block a direct one, at no cost. The relay carries a fair-use amount of traffic per game each month; past it, the relay is off for that game until the next month, so players whose networks block a direct connection can't join until then, and the agent can tell you where your game stands. A host playing in a browser must keep the game's tab open and in front, because browsers pause hidden tabs, which pauses the game for everyone. When the host leaves, the session ends. A host can remove a player for good; a player the host's game could not connect to in time can simply join again.

## Dedicated servers

WASD Engine runs your game's server build, and players can join at any time. Pro includes one Small server, Max one Medium server, and Ultra one Large server. Each server size has a monthly price and fixed amounts of CPU, memory, monthly bandwidth, and storage; the WASD Engine website and the agent show the current sizes and prices. Any account with a valid payment method can buy a server, on any plan, and nothing is charged until you confirm the purchase on the website. You can ask the agent for one when your game needs it, or buy one first on the **Game servers** page of your account on the website: the next server of that size that you ask the agent for uses it, with nothing more to pay. The agent and the website show the server that your plan includes as included, and any that WASD Engine gave your account as free, and confirming one of these needs no card.

- **Unused servers.** A server that no game uses yet, such as the one your plan includes, shows as unused: in the **Game servers** row at the bottom of the sidebar, in **Settings → Account**, and on your account page on the WASD Engine website, beside the servers you buy. To use it, ask the agent to put your game on a game server. You can cancel an unused server that you pay for on the **Game servers** page, and the rest of its month is credited. One whose invoice is unpaid shows as suspended, and a game can use it once you pay.
- **Changing your plan.** The server that your plan includes can be of its size or a smaller one. When you move to a bigger plan, it keeps running, and you can change it to the bigger size for free. When you move to a smaller plan, or your plan ends, a server that your plan no longer covers is suspended, and you get an email: change it to the size that your plan includes, for free, or pay for it, and it starts again with its world. A server that stays suspended for a month is deleted, after another email.
- **Bandwidth.** You get an email when a server has used 70%, 90%, and 100% of its monthly bandwidth. At 100% the server stops for the rest of its billing month and starts again when the allowance resets; nothing extra is ever charged.
- **Sleeping.** Every server with no players for 15 minutes saves its world and sleeps, and it wakes in a few seconds when a player joins; the game can tell that player the server is starting. Sleeping keeps prices low. If your world has to change while nobody plays, such as crops that grow, ask the agent to have the game catch up on the time that passed when the server wakes.
- **Backups.** A server is backed up every hour while players are on, when it goes to sleep, and before each update, and backups are kept for 7 days.
- **Updates.** Releasing a new version of the game updates its servers, and players get a one-minute warning first. Players on an older version of the game cannot join a server that runs a newer one.
- **Stopping and deleting.** A stopped server still counts toward the bill, or toward your free servers. Deleting a paid server takes its monthly price off your bill, unless the confirmation page says another of your servers keeps it, such as a suspended server that starts again in its place; deleting a free one leaves your bill as it is, unless that page says otherwise, and the free server can cover another one. Either way, its data is deleted 7 days later.

## Players sign in

Players sign in with a WASD Engine account before they can join. On the game's page on the WASD Engine website, the page signs them in; when the game is opened from its own link, a sign-in window opens. A game started from WASD Engine's game library uses the app's sign-in and stays signed in while it runs, for up to a week; signing out of WASD Engine ends it within the hour. A game sees each player's username and a player id that stays the same across devices, never an email address or account.
