from datetime import datetime, timezone
import json
import logging
from ipaddress import ip_address
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import uuid4
from fail2ban.server.action import ActionBase

class TripAction(ActionBase):
    def start(self): pass
    def stop(self): pass
    def ban(self, aInfo):
        path = self._path(aInfo)
        expires = float(aInfo["time"]) + int(aInfo["bantime"])
        with NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as marker:
            temporary = Path(marker.name)
            try:
                source = "auth" if aInfo["matches"] else "manual"
                marker.write(f"{expires} {source}")
                marker.flush()
                temporary.chmod(0o644)
                temporary.replace(path)
            finally:
                temporary.unlink(missing_ok=True)
        self._activity(path, "ban", source)
    def unban(self, aInfo):
        path = self._path(aInfo)
        try: path.unlink()
        except FileNotFoundError: return
        self._activity(path, "unban")
    @staticmethod
    def _activity(path, action, reason=None):
        log = path.parent / "activity.jsonl"
        entry = {"id": uuid4().hex, "at": datetime.now(timezone.utc).isoformat(), "action": action, "ip": path.name, "reason": reason}
        try:
            if log.exists() and log.stat().st_size >= 256 * 1024: log.replace(log.with_suffix(".jsonl.1"))
            with log.open("a") as output:
                log.chmod(0o644); output.write(json.dumps(entry) + chr(10))
        except OSError: logging.getLogger(__name__).warning("Could not record Trip Fail2Ban activity", exc_info=True)
    @staticmethod
    def _path(aInfo): return Path("/fail2ban/bans") / ip_address(str(aInfo["ip"])).compressed

Action = TripAction
