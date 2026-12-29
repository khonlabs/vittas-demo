"""Who the user is and whether they have to sign in, with Flask-Login."""

from flask_login.login_manager import LoginManager

from vittas._core.functions import measured, patch
from vittas._core.step import StepOptions

_LOAD = StepOptions("load user", "guard", "Flask-Login", is_lazy=True)
# Only runs when the user may not see the page
_REFUSE = StepOptions("login_required", "guard", "@login_required")


def measure_login() -> None:
    patch(LoginManager, "_load_user", lambda original: measured(original, _LOAD))
    for name in ("unauthorized", "needs_refresh"):
        patch(LoginManager, name, lambda original: measured(original, _REFUSE))
