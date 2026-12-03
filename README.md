# WordFuse

**Play WordFuse:** [WordFuse](https://wordfuse.onrender.com/)

WordFuse is a real-time multiplayer word game. Players take turns passing a ticking bomb by submitting a valid word that contains the syllable currently shown. Keep the chain going before the timer runs out—or lose a life when the bomb explodes.

## How to play

- Create a room and invite others with its room code, or join an existing room.
- The host starts the round once at least two players are in the room. Turns then move between players who are still alive.
- Submit a word from the game’s German word list that contains the displayed syllable before the countdown ends.
- A correct word passes the turn and earns points. Longer words, a maintained combo, and faster typing contribute to the score.
- Invalid or previously used words do not pass the turn. If the timer expires, the current player loses a life. The player with the highest score wins.

Rooms also include a chat, player profiles, and a live scoreboard.

## Room settings

The host can configure settings for the next round:

- Syllables: Choose a static or expanding syllable pool, set its starting size, and optionally prevent syllables from repeating. In dynamic mode, the pool grows as the round progresses.
- Lives: Set starting and maximum lives, or disable extra lives earned during play.
- Bomb timer:Use a fixed duration or shorten the timer gradually after each full cycle of turns, down to a chosen minimum.

## Run locally

Requires Python 3.10 or later. From the project folder, run `python3 server.py` and open [http://localhost:8000](http://localhost:8000). No external Python packages are required.

## License

WordFuse is licensed under the Apache License 2.0. See [LICENSE](LICENSE). Third-party assets and data may be subject to separate terms and are not relicensed by this notice.
