from __future__ import annotations

import base64
import binascii
import json
import math
import random
import re
import secrets
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
WORDS = {line.strip().casefold() for line in (ROOT / "data/german_words.txt").open(encoding="utf-8") if line.strip()}
SYLLABLES = [line.strip() for line in (ROOT / "data/syllables23.txt").open(encoding="utf-8")
             if line.strip()]
SYLLABLE_DIFFICULTIES = {str(count): count for count in range(200, 2001, 200)}
SYLLABLE_DIFFICULTIES["700"] = 700
SYLLABLE_DIFFICULTIES.update({str(count): count for count in range(100, 2001, 100)})
SYLLABLE_DIFFICULTIES.update({"easy": 100, "medium": 200, "hard": 300, "extreme": 400})
DEFAULT_SYLLABLE_SETTINGS = {"mode": "static", "difficulty": "800", "additionsPerTurn": 1, "noRepeat": False}
DEFAULT_LIFE_SETTINGS = {"noNewLives": False, "startLives": 3, "maxLives": 5}
DEFAULT_SPEED_SETTINGS = {"mode": "static", "duration": 7.0, "startDuration": 7.0,
                          "minimumDuration": 1.0, "decrementPercent": 10.0}
MAX_CHAT_WORDS = 200
MAX_CHAT_CHARS = 10000
PLAYER_OFFLINE_SECONDS = 10
ROOMS: dict[str, dict] = {}
LOCK = threading.RLock()
ROOM_CHANGED = threading.Condition(LOCK)


def notify_room(room):
    room["revision"] = room.get("revision", 0) + 1
    ROOM_CHANGED.notify_all()


def get_host_id(room):
    player_ids = {player["id"] for player in room.get("players", [])}
    host_id = room.get("host_id")
    if host_id not in player_ids:
        host_id = room["players"][0]["id"] if room.get("players") else None
        room["host_id"] = host_id
    return host_id


def emit_sound(room, sound, score_event=None):
    event_id = room.get("sound_event_id", 0) + 1
    room["sound_event_id"] = event_id
    event = {"id": event_id, "sound": sound, "at": time.time()}
    if score_event:
        event["score"] = score_event
    events = room.setdefault("sound_events", [])
    events.append(event)
    room["sound_events"] = events[-100:]
    notify_room(room)


def parse_avatar(value):
    if not value:
        return None, None
    match = re.fullmatch(r"data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})", str(value))
    if not match:
        raise ValueError("Bitte wähle ein gültiges Bild aus.")
    image_type, encoded = match.groups()
    try:
        content = base64.b64decode(encoded, validate=True)
    except binascii.Error as error:
        raise ValueError("Das Bild konnte nicht gelesen werden.") from error
    if len(content) > 72 * 1024:
        raise ValueError("Das Bild ist zu groß. Bitte wähle ein kleineres Bild.")
    valid = ((image_type == "jpeg" and content.startswith(b"\xff\xd8\xff"))
             or (image_type == "png" and content.startswith(b"\x89PNG\r\n\x1a\n"))
             or (image_type == "webp" and content.startswith(b"RIFF") and content[8:12] == b"WEBP"))
    if not valid:
        raise ValueError("Das Bildformat wird nicht unterstützt.")
    return content, f"image/{image_type}"


def finish_round(room, winner):
    winner_name = winner["name"] if winner else None
    winner_id = winner["id"] if winner else None
    cutoff = time.time() - PLAYER_OFFLINE_SECONDS
    room["players"] = [p for p in room["players"]
                       if p.get("last_seen", time.time()) >= cutoff]
    spectators = [p for p in room.get("spectators", [])
                  if p.get("last_seen", time.time()) >= cutoff]
    room["spectators"] = []
    for spectator in spectators:
        if len(room["players"]) >= 10:
            break
        player = dict(spectator)
        player["lives"] = 0
        player["score"] = 0
        player["combo"] = 1
        player["life_rewards"] = 0
        player["draft"] = ""
        player["display_text"] = ""
        player["display_syllable"] = ""
        player["typing_started_at"] = None
        player["spectator_spawn"] = True
        room["players"].append(player)
    get_host_id(room)
    room["phase"] = "lobby"
    room["winner"] = winner_name
    room["winner_id"] = winner_id
    room["current"] = None
    room["deadline"] = 0
    room["turn"] = 0
    room["round_syllables"] = None
    room["round_life_settings"] = None
    room["round_speed_settings"] = None
    room["speed_cycle_pending"] = []
    if not room["players"]:
        ROOMS.pop(room["code"], None)
    notify_room(room)


def new_round(room, completed_turn=False, completed_player_id=None):
    room["turn_id"] = room.get("turn_id", 0) + 1
    active = [p for p in room["players"] if p["lives"] > 0]
    if not active:
        winner = max(room["players"], key=lambda p: p.get("score", 0), default=None)
        finish_round(room, winner)
        return
    if len(active) == 1 and all(active[0]["score"] > player.get("score", 0)
                                for player in room["players"] if player["id"] != active[0]["id"]):
        finish_round(room, active[0])
        return
    speed_settings = room.get("round_speed_settings") or room.get("speed_settings", DEFAULT_SPEED_SETTINGS)
    pending = set(room.get("speed_cycle_pending", []))
    if completed_turn:
        pending.discard(completed_player_id or room.get("current"))
    active_ids = {p["id"] for p in active}
    pending.intersection_update(active_ids)
    if speed_settings.get("mode") == "dynamic" and not pending and room.get("speed_cycle_pending"):
        current_duration = float(room.get("current_bomb_duration", speed_settings["startDuration"]))
        next_duration = max(speed_settings["minimumDuration"],
                            round(current_duration * (1 - speed_settings["decrementPercent"] / 100), 2))
        room["current_bomb_duration"] = next_duration
        pending = set(active_ids)
    elif not room.get("speed_cycle_pending"):
        pending = set(active_ids)
    room["speed_cycle_pending"] = list(pending)
    room["seconds"] = float(room.get("current_bomb_duration", speed_settings.get("duration", 7.0)))
    room["phase"] = "playing"
    current_player = active[room.get("turn", 0) % len(active)]
    room["current"] = current_player["id"]
    current_player["draft"] = ""
    current_player["typing_sequence"] = 0
    current_player["typing_started_at"] = None
    room["turn"] = (room.get("turn", 0) + 1) % len(active)
    syllable_round = room.get("round_syllables")
    if not syllable_round:
        settings = room.get("syllable_settings", DEFAULT_SYLLABLE_SETTINGS)
        initial_count = SYLLABLE_DIFFICULTIES.get(settings.get("difficulty"), 800)
        syllable_round = {"mode": settings.get("mode", "static"), "additions_per_turn": settings.get("additionsPerTurn", 1),
                          "no_repeat": bool(settings.get("noRepeat")), "pool": SYLLABLES[:initial_count],
                          "reserve": SYLLABLES[initial_count:], "used": []}
        room["round_syllables"] = syllable_round
    if syllable_round["mode"] == "dynamic" and syllable_round["reserve"]:
        add_count = min(syllable_round["additions_per_turn"], len(syllable_round["reserve"]))
        syllable_round["pool"].extend(syllable_round["reserve"][:add_count])
        del syllable_round["reserve"][:add_count]
    candidates = [item for item in syllable_round["pool"] if item not in syllable_round["used"]]
    if not candidates and syllable_round["mode"] == "dynamic" and syllable_round["reserve"]:
        # Keep dynamic rounds moving if no unused syllable remains in the active roster.
        add_count = min(max(1, syllable_round["additions_per_turn"]), len(syllable_round["reserve"]))
        syllable_round["pool"].extend(syllable_round["reserve"][:add_count])
        del syllable_round["reserve"][:add_count]
        candidates = [item for item in syllable_round["pool"] if item not in syllable_round["used"]]
    if not candidates and syllable_round["no_repeat"]:
        winner = max(room["players"], key=lambda p: p.get("score", 0), default=None)
        finish_round(room, winner)
        return
    if candidates:
        room["syllable"] = random.choice(candidates)
        if syllable_round["no_repeat"]:
            syllable_round["used"].append(room["syllable"])
    else:
        room["syllable"] = random.choice(syllable_round["pool"] or SYLLABLES[:100])
    room["deadline"] = time.time() + room["seconds"]
    room["used"] = room.get("used", [])
    notify_room(room)


def begin_game(room):
    room["winner"] = None
    room["winner_id"] = None
    room["game_id"] = room.get("game_id", 0) + 1
    room["used"] = []
    settings = room.get("syllable_settings", DEFAULT_SYLLABLE_SETTINGS)
    initial_count = SYLLABLE_DIFFICULTIES.get(settings.get("difficulty"), 800)
    room["round_syllables"] = {"mode": settings.get("mode", "static"), "additions_per_turn": settings.get("additionsPerTurn", 1),
                               "no_repeat": bool(settings.get("noRepeat")), "pool": SYLLABLES[:initial_count],
                               "reserve": SYLLABLES[initial_count:], "used": []}
    room["round_life_settings"] = dict(room.get("life_settings", DEFAULT_LIFE_SETTINGS))
    room["round_speed_settings"] = dict(room.get("speed_settings", DEFAULT_SPEED_SETTINGS))
    room["current_bomb_duration"] = (room["round_speed_settings"]["duration"]
                                     if room["round_speed_settings"]["mode"] == "static"
                                     else room["round_speed_settings"]["startDuration"])
    room["seconds"] = room["current_bomb_duration"]
    room["turn"] = 0
    for player in room["players"]:
        player["lives"] = room["round_life_settings"]["startLives"]
        player["spectator_spawn"] = False
        player["score"] = 0
        player["combo"] = 1
        player["life_rewards"] = 0
        player["draft"] = ""
        player["display_text"] = ""
        player["display_syllable"] = ""
        player["typing_started_at"] = None
    room["speed_cycle_pending"] = [p["id"] for p in room["players"] if p["lives"] > 0]
    new_round(room)


def prune_disconnected_members(room, now=None):
    now = time.time() if now is None else now
    cutoff = now - PLAYER_OFFLINE_SECONDS
    stale_players = [p for p in room["players"] if p.get("last_seen", now) < cutoff]
    stale_spectators = [p for p in room.get("spectators", []) if p.get("last_seen", now) < cutoff]
    if not stale_players and not stale_spectators:
        return

    stale_ids = {p["id"] for p in stale_players}
    previous_active = [p for p in room["players"] if p.get("lives", 0) > 0]
    turn_index = room.get("turn", 0) % len(previous_active) if previous_active else 0
    next_player_id = previous_active[turn_index]["id"] if previous_active else None
    current_was_removed = room.get("current") in stale_ids
    removed_current_id = room.get("current") if current_was_removed else None
    room["players"] = [p for p in room["players"] if p["id"] not in stale_ids]
    room["spectators"] = [p for p in room.get("spectators", []) if p not in stale_spectators]
    get_host_id(room)

    if room["phase"] == "playing" and stale_players:
        room["speed_cycle_pending"] = [player_id for player_id in room.get("speed_cycle_pending", [])
                                        if player_id not in stale_ids]
        if current_was_removed:
            room["current"] = None
            if room["players"]:
                active_after_removal = [p for p in room["players"] if p.get("lives", 0) > 0]
                if next_player_id in {p["id"] for p in active_after_removal}:
                    room["turn"] = next(i for i, p in enumerate(active_after_removal)
                                         if p["id"] == next_player_id)
                elif active_after_removal:
                    room["turn"] %= len(active_after_removal)
                new_round(room, completed_turn=True, completed_player_id=removed_current_id)
            else:
                finish_round(room, None)
            return

        active = [p for p in room["players"] if p.get("lives", 0) > 0]
        if not active:
            finish_round(room, max(room["players"], key=lambda p: p.get("score", 0), default=None))
            return
        if len(active) == 1 and all(active[0].get("score", 0) > p.get("score", 0)
                                    for p in room["players"] if p["id"] != active[0]["id"]):
            finish_round(room, active[0])
            return
        active_ids = {p["id"] for p in active}
        if next_player_id in active_ids:
            room["turn"] = next(i for i, player in enumerate(active) if player["id"] == next_player_id)
        else:
            room["turn"] %= len(active)
        room["speed_cycle_pending"] = [player_id for player_id in room.get("speed_cycle_pending", [])
                                        if player_id in active_ids]

    if not room["players"] and not room.get("spectators"):
        ROOMS.pop(room["code"], None)
        ROOM_CHANGED.notify_all()
    else:
        notify_room(room)


def public_room(room, event_since=0):
    now = time.time()
    prune_disconnected_members(room, now)
    if room["phase"] == "playing" and now >= room["deadline"]:
        player = next((p for p in room["players"] if p["id"] == room["current"]), None)
        if player:
            player["lives"] = max(0, player["lives"] - 1)
            player["combo"] = 1
            player["draft"] = ""
        emit_sound(room, "explosion", {"playerId": player["id"] if player else None})
        new_round(room, completed_turn=True, completed_player_id=room.get("current"))
    players = [{"id": p["id"], "name": p["name"], "lives": p["lives"],
                "hasAvatar": bool(p.get("avatar_data")),
                "draft": p.get("draft", "") if p["id"] == room.get("current") else "",
                "displayText": p.get("display_text", ""),
                "displaySyllable": p.get("display_syllable", ""),
                "lifeRewards": p.get("life_rewards", 0),
                "spectatorSpawn": p.get("spectator_spawn", False),
                "score": p.get("score", 0), "combo": p.get("combo", 1)} for p in room["players"]]
    return {"code": room["code"], "phase": room["phase"], "players": players,
            "current": room.get("current"), "syllable": room.get("syllable", ""),
            "secondsLeft": max(0, round(room.get("deadline", 0) - now)),
            "seconds": room["seconds"], "winner": room.get("winner"),
            "winnerId": room.get("winner_id"),
            "hostId": get_host_id(room),
            "revision": room.get("revision", 0), "turnId": room.get("turn_id", 0),
            "gameId": room.get("game_id", 0),
            "spectators": [{"id": p["id"], "name": p["name"]} for p in room.get("spectators", [])],
            "soundEventId": room.get("sound_event_id", 0),
            "soundEvents": [event for event in room.get("sound_events", []) if event["id"] > event_since],
            "chat": room["chat"][-40:], "usedCount": len(room.get("used", [])),
            "syllableSettings": dict(room.get("syllable_settings", DEFAULT_SYLLABLE_SETTINGS)),
            "lifeSettings": dict(room.get("life_settings", DEFAULT_LIFE_SETTINGS)),
            "roundLifeSettings": dict(room.get("round_life_settings") or room.get("life_settings", DEFAULT_LIFE_SETTINGS)),
            "speedSettings": dict(room.get("speed_settings", DEFAULT_SPEED_SETTINGS)),
            "roundSpeedSettings": dict(room.get("round_speed_settings") or room.get("speed_settings", DEFAULT_SPEED_SETTINGS))}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, *_args):
        pass

    def send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_body(self):
        return json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/public-rooms":
            with LOCK:
                for room in list(ROOMS.values()):
                    if room.get("is_public"):
                        prune_disconnected_members(room)
                rooms = []
                for room in reversed(list(ROOMS.values())):
                    if not room.get("is_public") or not room["players"]:
                        continue
                    host_id = get_host_id(room)
                    host = next((p for p in room["players"] if p["id"] == host_id), None)
                    rooms.append({"code": room["code"], "name": room.get("room_name", room["code"]), "hostName": host["name"] if host else "",
                                  "members": len(room["players"]) + len(room.get("spectators", [])),
                                  "capacity": 10, "phase": room["phase"]})
                return self.send_json({"rooms": rooms})
        if parsed.path == "/api/avatar":
            query = dict(part.split("=", 1) for part in parsed.query.split("&") if "=" in part)
            code, player_id = query.get("code", "").upper(), query.get("playerId", "")
            with LOCK:
                room = ROOMS.get(code)
                player = next((p for p in room["players"] if p["id"] == player_id), None) if room else None
                if not player or not player.get("avatar_data"):
                    return self.send_json({"error": "Spielerbild nicht gefunden."}, 404)
                image_data, image_type = player["avatar_data"], player["avatar_type"]
            self.send_response(200)
            self.send_header("Content-Type", image_type)
            self.send_header("Content-Length", str(len(image_data)))
            self.send_header("Cache-Control", "private, max-age=86400, immutable")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(image_data)
            return
        if parsed.path == "/api/chat-image":
            query = dict(part.split("=", 1) for part in parsed.query.split("&") if "=" in part)
            code, image_id = query.get("code", "").upper(), query.get("imageId", "")
            with LOCK:
                room = ROOMS.get(code)
                image = room.get("chat_images", {}).get(image_id) if room else None
                if not image:
                    return self.send_json({"error": "Chatbild nicht gefunden."}, 404)
                image_data, image_type = image
            self.send_response(200)
            self.send_header("Content-Type", image_type)
            self.send_header("Content-Length", str(len(image_data)))
            self.send_header("Cache-Control", "private, max-age=86400, immutable")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(image_data)
            return
        if parsed.path == "/api/state":
            query = dict(part.split("=", 1) for part in parsed.query.split("&") if "=" in part)
            code = query.get("code", "").upper()
            with ROOM_CHANGED:
                room = ROOMS.get(code)
                if not room:
                    return self.send_json({"error": "Raum nicht gefunden"}, 404)
                player_id = query.get("playerId", "")
                player = next((p for p in room["players"] if p["id"] == player_id), None)
                spectator = next((p for p in room.get("spectators", []) if p["id"] == player_id), None)
                if player or spectator:
                    (player or spectator)["last_seen"] = time.time()
                since = query.get("since")
                if since is not None and int(since) == room.get("revision", 0):
                    if room["phase"] == "playing":
                        remaining = max(0, room.get("deadline", 0) - time.time())
                    else:
                        remaining = 20
                    ROOM_CHANGED.wait(timeout=min(1, remaining) if remaining else 0)
                    room = ROOMS.get(code)
                    if not room:
                        return self.send_json({"error": "Raum nicht gefunden"}, 404)
                event_since = int(query.get("eventSince", 0))
                return self.send_json(public_room(room, event_since))
        return super().do_GET()

    def do_POST(self):
        try:
            body = self.read_body()
            with LOCK:
                if self.path == "/api/create":
                    name = str(body.get("name", "")).strip()[:20]
                    if not name:
                        return self.send_json({"error": "Bitte gib einen Namen ein."}, 400)
                    is_public = body.get("isPublic") is True
                    room_name = " ".join(str(body.get("roomName", "")).split()) if is_public else ""
                    if is_public:
                        if not room_name or len(room_name) > 32:
                            return self.send_json({"error": "Bitte gib einen Raumnamen mit höchstens 32 Zeichen ein."}, 400)
                        for existing in list(ROOMS.values()):
                            if existing.get("is_public"):
                                prune_disconnected_members(existing)
                        if any(r.get("is_public") and r.get("room_name", "").casefold() == room_name.casefold() for r in ROOMS.values()):
                            return self.send_json({"error": "Dieser Raumname ist bereits vergeben."}, 400)
                    code = "".join(secrets.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") for _ in range(4))
                    while code in ROOMS:
                        code = "".join(secrets.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") for _ in range(4))
                    avatar_data, avatar_type = parse_avatar(body.get("avatar"))
                    player = {"id": secrets.token_hex(8), "name": name, "lives": 3, "avatar_data": avatar_data, "avatar_type": avatar_type, "draft": "", "display_text": "", "display_syllable": "", "life_rewards": 0, "score": 0, "combo": 1, "typing_started_at": None, "last_seen": time.time()}
                    ROOMS[code] = {"code": code, "is_public": body.get("isPublic") is True, "players": [player], "host_id": player["id"], "spectators": [], "phase": "lobby", "seconds": min(60, max(7, int(body.get("seconds", 7)))), "chat": [], "used": [], "turn": 0, "revision": 0, "turn_id": 0, "game_id": 0, "sound_event_id": 0, "sound_events": [], "chat_images": {}, "syllable_settings": dict(DEFAULT_SYLLABLE_SETTINGS), "life_settings": dict(DEFAULT_LIFE_SETTINGS), "speed_settings": dict(DEFAULT_SPEED_SETTINGS), "round_syllables": None, "round_life_settings": None, "round_speed_settings": None, "speed_cycle_pending": []}
                    if is_public:
                        ROOMS[code]["room_name"] = room_name
                    return self.send_json({"code": code, "playerId": player["id"]})
                code = str(body.get("code", "")).upper()
                room = ROOMS.get(code)
                if not room:
                    return self.send_json({"error": "Raum nicht gefunden."}, 404)
                player_id = str(body.get("playerId", ""))
                player = next((p for p in room["players"] if p["id"] == player_id), None)
                spectator = next((p for p in room.get("spectators", []) if p["id"] == player_id), None)
                if self.path == "/api/settings":
                    if not player or get_host_id(room) != player_id:
                        return self.send_json({"error": "Nur der Host kann die Einstellungen ändern."}, 403)
                    settings = body.get("syllableSettings", {})
                    life_settings = body.get("lifeSettings", room.get("life_settings", DEFAULT_LIFE_SETTINGS))
                    speed_settings = body.get("speedSettings", room.get("speed_settings", DEFAULT_SPEED_SETTINGS))
                    mode = str(settings.get("mode", "static"))
                    difficulty = str(settings.get("difficulty", "800"))
                    if mode not in {"static", "dynamic"} or difficulty not in SYLLABLE_DIFFICULTIES:
                        return self.send_json({"error": "Bitte prüfe Silbenmodus und Schwierigkeit."}, 400)
                    try:
                        additions = int(settings.get("additionsPerTurn", 1))
                    except (ValueError, TypeError):
                        return self.send_json({"error": "Neue Silben pro Zug muss eine Zahl sein."}, 400)
                    if not 1 <= additions <= 10000:
                        return self.send_json({"error": "Neue Silben pro Zug muss zwischen 1 und 10.000 liegen."}, 400)
                    try:
                        start_lives = int(life_settings.get("startLives", 3))
                        max_lives = int(life_settings.get("maxLives", 5))
                    except (ValueError, TypeError):
                        return self.send_json({"error": "Startleben und Maximallleben müssen Zahlen sein."}, 400)
                    if not 1 <= start_lives <= 10 or not start_lives <= max_lives <= 10:
                        return self.send_json({"error": "Das Maximum muss mindestens den Startleben entsprechen und darf höchstens 10 sein."}, 400)
                    speed_mode = str(speed_settings.get("mode", "static"))
                    if speed_mode not in {"static", "dynamic"}:
                        return self.send_json({"error": "Bitte wähle eine gültige Geschwindigkeit aus."}, 400)
                    try:
                        duration = float(speed_settings.get("duration", 7))
                        start_duration = float(speed_settings.get("startDuration", 7))
                        minimum_duration = float(speed_settings.get("minimumDuration", 1))
                        decrement_percent = float(speed_settings.get("decrementPercent", 10))
                    except (ValueError, TypeError):
                        return self.send_json({"error": "Bitte gib gültige Zeiten und ein gültiges Prozentinkrement ein."}, 400)
                    speed_values = (duration, start_duration, minimum_duration, decrement_percent)
                    if any(not math.isfinite(value) or round(value, 2) != value for value in speed_values):
                        return self.send_json({"error": "Zeiten und Prozentinkrement dürfen höchstens zwei Nachkommastellen haben."}, 400)
                    if duration < 1 or start_duration < 1 or minimum_duration < 1:
                        return self.send_json({"error": "Die Bombendauer muss mindestens 1 Sekunde betragen."}, 400)
                    if minimum_duration > start_duration:
                        return self.send_json({"error": "Die Mindestdauer darf nicht größer als die Startdauer sein."}, 400)
                    if not 0 < decrement_percent <= 100:
                        return self.send_json({"error": "Das Verkürzungsinkrement muss größer als 0 und höchstens 100 Prozent sein."}, 400)
                    room["syllable_settings"] = {"mode": mode, "difficulty": difficulty,
                                                 "additionsPerTurn": additions, "noRepeat": bool(settings.get("noRepeat", False))}
                    room["life_settings"] = {"noNewLives": bool(life_settings.get("noNewLives", False)),
                                              "startLives": start_lives, "maxLives": max_lives}
                    room["speed_settings"] = {"mode": speed_mode, "duration": round(duration, 2),
                                              "startDuration": round(start_duration, 2),
                                              "minimumDuration": round(minimum_duration, 2),
                                              "decrementPercent": round(decrement_percent, 2)}
                    notify_room(room)
                    return self.send_json({"ok": True, "syllableSettings": room["syllable_settings"],
                                           "lifeSettings": room["life_settings"], "speedSettings": room["speed_settings"]})
                if self.path == "/api/leave":
                    if player:
                        was_current = room.get("current") == player_id
                        room["players"].remove(player)
                        get_host_id(room)
                        if not room["players"]:
                            ROOMS.pop(code, None)
                        elif was_current and room["phase"] == "playing":
                            new_round(room)
                        if code in ROOMS:
                            notify_room(room)
                        else:
                            ROOM_CHANGED.notify_all()
                    else:
                        spectators = room.get("spectators", [])
                        spectator = next((p for p in spectators if p["id"] == player_id), None)
                        if spectator:
                            spectators.remove(spectator)
                            notify_room(room)
                    return self.send_json({"ok": True})
                if self.path == "/api/join":
                    prune_disconnected_members(room)
                    name = str(body.get("name", "")).strip()[:20]
                    if not name:
                        return self.send_json({"error": "Bitte gib einen Namen ein."}, 400)
                    spectators = room.setdefault("spectators", [])
                    if len(room["players"]) + len(spectators) >= 10:
                        return self.send_json({"error": "Der Raum ist voll (maximal 10 Spieler)."}, 400)
                    if any(p["name"].casefold() == name.casefold()
                           for p in room["players"] + spectators):
                        return self.send_json({"error": "Dieser Name ist bereits vergeben."}, 400)
                    avatar_data, avatar_type = parse_avatar(body.get("avatar"))
                    player = {"id": secrets.token_hex(8), "name": name, "lives": 3, "avatar_data": avatar_data, "avatar_type": avatar_type, "draft": "", "display_text": "", "display_syllable": "", "life_rewards": 0, "score": 0, "combo": 1, "typing_started_at": None, "last_seen": time.time()}
                    if room["phase"] == "playing":
                        spectators.append(player)
                        notify_room(room)
                        return self.send_json({"code": code, "playerId": player["id"], "spectator": True})
                    if room["phase"] != "lobby":
                        return self.send_json({"error": "Diesem Raum kann gerade nicht beigetreten werden."}, 400)
                    room["players"].append(player)
                    notify_room(room)
                    return self.send_json({"code": code, "playerId": player["id"]})
                if self.path == "/api/start":
                    if not room["players"] or get_host_id(room) != player_id:
                        return self.send_json({"error": "Nur der Spielleiter kann starten."}, 403)
                    if len(room["players"]) < 2:
                        return self.send_json({"error": "Zum Spielen braucht ihr mindestens zwei Personen."}, 400)
                    begin_game(room)
                    return self.send_json({"ok": True})
                if self.path == "/api/life":
                    if not player or player["lives"] <= 0:
                        return self.send_json({"error": "Der Spieler ist nicht mehr im Spiel."}, 403)
                    life_settings = room.get("round_life_settings") or room.get("life_settings", DEFAULT_LIFE_SETTINGS)
                    reward_id = int(body.get("rewardId", 0))
                    claimed = player.get("life_rewards", 0)
                    if life_settings.get("noNewLives"):
                        return self.send_json({"ok": True, "lives": player["lives"], "lifeRewards": claimed, "disabled": True})
                    if reward_id <= claimed:
                        return self.send_json({"ok": True, "lives": player["lives"], "lifeRewards": claimed})
                    if reward_id != claimed + 1:
                        return self.send_json({"error": "Die Lebensbelohnung ist nicht gültig."}, 409)
                    player["life_rewards"] = reward_id
                    player["lives"] = min(life_settings["maxLives"], player["lives"] + 1)
                    notify_room(room)
                    return self.send_json({"ok": True, "lives": player["lives"], "lifeRewards": reward_id})
                if self.path == "/api/typing":
                    if not player or room["phase"] != "playing" or player_id != room["current"]:
                        return self.send_json({"error": "Du bist gerade nicht an der Reihe."}, 403)
                    if int(body.get("turnId", -1)) != room.get("turn_id", 0):
                        return self.send_json({"error": "Dieser Zug ist bereits vorbei."}, 409)
                    if time.time() >= room["deadline"]:
                        public_room(room)
                        return self.send_json({"error": "Die Zeit ist abgelaufen."}, 400)
                    sequence = int(body.get("sequence", 0))
                    if sequence <= player.get("typing_sequence", 0):
                        return self.send_json({"ok": True})
                    player["typing_sequence"] = sequence
                    draft = " ".join(str(body.get("text", "")).split())[:44]
                    if draft and player.get("typing_started_at") is None:
                        player["typing_started_at"] = time.time()
                    if draft:
                        player["display_text"] = ""
                    player["draft"] = draft
                    notify_room(room)
                    return self.send_json({"ok": True})
                if self.path == "/api/word":
                    if not player or room["phase"] != "playing" or player_id != room["current"]:
                        return self.send_json({"error": "Du bist gerade nicht an der Reihe."}, 403)
                    event_since = max(0, int(body.get("eventSince", 0)))

                    def word_response(payload, status=200):
                        payload["state"] = public_room(room, event_since)
                        return self.send_json(payload, status)

                    word = str(body.get("word", "")).strip()
                    if time.time() >= room["deadline"]:
                        return word_response({"error": "Die Zeit ist abgelaufen."}, 400)
                    player["draft"] = ""
                    if not word or len(word) > 80 or not any(ch.isalpha() for ch in word) or room["syllable"].casefold() not in word.casefold():
                        emit_sound(room, "wrong", {"playerId": player_id})
                        notify_room(room)
                        return word_response({"error": "Das Wort enthält die Buchstabenfolge nicht." if word else "Bitte gib ein Wort ein."}, 400)
                    if word in room["used"]:
                        emit_sound(room, "locked", {"playerId": player_id})
                        notify_room(room)
                        return word_response({"error": "LOCKED – dieses Wort wurde schon verwendet.", "locked": True}, 409)
                    if word.casefold() not in WORDS:
                        emit_sound(room, "wrong", {"playerId": player_id})
                        notify_room(room)
                        return word_response({"error": "Dieses Wort steht nicht in der Wortliste. Versuch es noch einmal!", "wrong": True}, 422)
                    room["used"].append(word)
                    now = time.time()
                    started_at = player.get("typing_started_at") or (room["deadline"] - room["seconds"])
                    elapsed = min(room["seconds"], max(0.0, now - started_at))
                    speed_factor = 1 + 0.12 * (room["seconds"] - elapsed) / room["seconds"]
                    combo_used = max(1, player.get("combo", 1))
                    word_length = len(word)
                    combo_factor = 1 + 0.08 * (combo_used - 1)
                    raw_score_gain = (word_length ** 2) * 10 * combo_factor * speed_factor
                    score_gain = max(100, int((raw_score_gain + 50) // 100) * 100)
                    score_before = player.get("score", 0)
                    player["score"] = score_before + score_gain
                    player["combo"] = combo_used + 1
                    life_settings = room.get("round_life_settings") or room.get("life_settings", DEFAULT_LIFE_SETTINGS)
                    earned_life = bool(body.get("lifeEarned")) and not life_settings.get("noNewLives") and player["lives"] < life_settings["maxLives"]
                    emit_sound(room, "getlive" if earned_life else "won", {
                        "playerId": player_id, "wordLength": word_length,
                        "elapsedSeconds": round(elapsed, 2), "points": score_gain,
                        "scoreBefore": score_before, "scoreAfter": player["score"],
                        "comboBefore": combo_used, "comboAfter": player["combo"],
                    })
                    submission_event = dict(room["sound_events"][-1])
                    player["display_text"] = word
                    player["display_syllable"] = room["syllable"]
                    new_round(room, completed_turn=True, completed_player_id=player_id)
                    return word_response({"ok": True, "submissionEvent": submission_event})
                if self.path == "/api/chat":
                    message = str(body.get("message", "")).strip()
                    if len(message) > MAX_CHAT_CHARS:
                        return self.send_json({"error": "Chatnachrichten dürfen höchstens 10.000 Zeichen lang sein."}, 400)
                    if len(message.split()) > MAX_CHAT_WORDS:
                        return self.send_json({"error": "Pro Chatnachricht sind höchstens 200 Wörter erlaubt."}, 400)
                    image_data, image_type = parse_avatar(body.get("image"))
                    speaker = player or spectator
                    if not speaker or (not message and not image_data):
                        return self.send_json({"error": "Bitte gib eine Nachricht ein oder wähle ein Bild aus."}, 400)
                    image_id = None
                    if image_data:
                        image_id = secrets.token_hex(8)
                        room.setdefault("chat_images", {})[image_id] = (image_data, image_type)
                    room["chat"].append({"name": speaker["name"], "message": message, "imageId": image_id, "at": time.time()})
                    room["chat"] = room["chat"][-40:]
                    retained_images = {item["imageId"] for item in room["chat"] if item.get("imageId")}
                    room["chat_images"] = {key: value for key, value in room["chat_images"].items() if key in retained_images}
                    notify_room(room)
                    return self.send_json({"ok": True})
            self.send_json({"error": "Unbekannte Aktion."}, 404)
        except (ValueError, TypeError, json.JSONDecodeError):
            self.send_json({"error": "Ungültige Anfrage."}, 400)


if __name__ == "__main__":
    print(f"WordFuse läuft auf http://localhost:8000 (Wörterbuch: {len(WORDS):,} Wörter)")
    ThreadingHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
