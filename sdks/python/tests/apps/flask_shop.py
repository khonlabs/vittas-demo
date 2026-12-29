"""A shop with everything that an app of Flask can have, also with habits that are easy to break."""

import io
import json
import logging
import threading
import time
from functools import wraps

from flask import (
    Blueprint,
    Flask,
    Response,
    abort,
    after_this_request,
    copy_current_request_context,
    g,
    jsonify,
    redirect,
    render_template_string,
    request,
    send_file,
    session,
    stream_template_string,
    stream_with_context,
    url_for,
)
from flask.sessions import SecureCookieSessionInterface
from flask.views import MethodView, View
from flask_login import LoginManager, UserMixin, login_required
from flask_restful import Api, Resource
from flask_sqlalchemy import SQLAlchemy
from flask_wtf import FlaskForm
from marshmallow import Schema, ValidationError, fields, validate
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.dispatcher import DispatcherMiddleware
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.routing import BaseConverter
from wtforms import IntegerField, StringField
from wtforms.validators import DataRequired, NumberRange

log = logging.getLogger("shop")


class OrderMissing(Exception):
    pass


class SignInFirst(Exception):
    pass


class StockAway(Exception):
    pass


class ItemSchema(Schema):
    product = fields.Str(required=True)
    amount = fields.Int(required=True, validate=validate.Range(max=10), data_key="howMany")


class OrderSchema(Schema):
    items = fields.List(fields.Nested(ItemSchema), required=True)
    address = fields.Nested(ItemSchema(many=True))
    prices = fields.Dict(keys=fields.Str(), values=fields.Int())
    tags = fields.List(fields.Int())


class OrderForm(FlaskForm):
    product = StringField(validators=[DataRequired()])
    amount = IntegerField(validators=[NumberRange(max=10)])


class User(UserMixin):
    id = "ann"


class Letter(BaseConverter):
    def to_python(self, value):
        if value == "z":
            raise RuntimeError("No letter")
        return value


class Sessions(SecureCookieSessionInterface):
    """One that keeps them somewhere else, which can be away."""

    def open_session(self, app, request):
        if "x-no-session" in request.headers:
            raise ConnectionError("The sessions are away")
        return super().open_session(app, request)


class Shelf(MethodView):
    init_every_request = False

    def get(self, name):
        return {"letters": len(name)}

    async def post(self, name):
        return {"letters": len(name)}, 201


class Page(View):
    methods = ["GET", "POST"]

    def dispatch_request(self):
        return "page"


def timed(view):
    @wraps(view)
    def run(*args, **kwargs):
        g.timed = True
        return view(*args, **kwargs)

    return run


db = SQLAlchemy()


class Order(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    product = db.Column(db.String)


class Report:
    """A middleware of WSGI that is a generator, so it starts to answer when the server asks for the first part."""

    def __init__(self, app):
        self.app = app

    def __call__(self, environ, start_response):
        if environ["PATH_INFO"] == "/wsgi/late":
            return self.late(start_response)
        if environ["PATH_INFO"] == "/wsgi/list":
            start_response("200 OK", [("Content-Type", "text/plain")])
            return [b"one"]
        if environ["PATH_INFO"] == "/wsgi/write":
            write = start_response("200 OK", [("Content-Type", "text/plain")])
            write(b"written")
            return []
        if environ["PATH_INFO"] == "/wsgi/crash":
            raise RuntimeError("No middleware")
        return self.app(environ, start_response)

    def late(self, start_response):
        start_response("202 Accepted", [("Content-Type", "text/plain")])
        yield b"late"


def make_admin():
    admin = Flask("admin")

    @admin.get("/users/<int:user_id>")
    def user(user_id):
        return {"user": user_id, "root": request.script_root}

    @admin.get("/crash")
    def crash():
        raise RuntimeError("No admin")

    return admin


def make_app():
    app = Flask(__name__)
    app.secret_key = "s"
    app.config.update(SQLALCHEMY_DATABASE_URI="sqlite://", WTF_CSRF_ENABLED=False)
    app.url_map.converters["letter"] = Letter
    app.session_interface = Sessions()
    db.init_app(app)
    with app.app_context():
        db.create_all()
        db.session.add(Order(id=1, product="tea"))
        db.session.commit()

    login = LoginManager(app)
    login.login_view = "sign_in"

    @login.request_loader
    def load(request):
        return User() if request.headers.get("x-key") == "admin" else None

    @app.before_request
    def open_shop():
        g.started = True

    @app.before_request
    def check_closed():
        if "x-closed" in request.headers:
            return "closed", 503
        if "x-broken" in request.headers:
            raise RuntimeError("No door")
        return None

    @app.after_request
    def stamp(response):
        if "x-stamp" in request.headers:
            raise RuntimeError("No stamp")
        response.headers["x-hooks"] = str(len(app.before_request_funcs[None]))
        response.headers["x-same"] = str(app.before_request_funcs[None][0] is open_shop)
        return response

    @app.teardown_request
    def clean_up(error):
        if "x-teardown" in request.headers:
            raise RuntimeError(f"No clean up after {error!r}")

    @app.errorhandler(OrderMissing)
    def order_missing(error):
        return {"error": str(error)}, 404

    @app.errorhandler(SignInFirst)
    def sign_in_first(error):
        return redirect(url_for("sign_in"))

    @app.errorhandler(StockAway)
    def stock_away(error):
        return {"error": "stock"}, 502

    @app.errorhandler(HTTPException)
    def http_problem(error):
        return error.get_response()

    @app.errorhandler(500)
    def crashed(error):
        return {"error": type(error.original_exception).__name__}, 500

    @app.get("/")
    def home():
        return "home"

    @app.get("/orders/<int:order_id>")
    @timed
    def order(order_id):
        if order_id == 9:
            raise OrderMissing("There is no order")
        if order_id == 500:
            raise RuntimeError("No order")
        found = db.session.get(Order, order_id)
        if found is None:
            abort(404)
        log.info("Found %s", found.product)
        return jsonify(id=found.id, product=found.product)

    @app.post("/orders")
    def add_order():
        try:
            asked = OrderSchema().load(request.get_json())
        except ValidationError as error:
            return error.messages, 422
        return asked, 201

    @app.post("/import")
    def import_orders():
        return ItemSchema(many=True).load(request.get_json())

    @app.post("/form")
    def form():
        form = OrderForm()
        if form.validate_on_submit():
            return {"product": form.product.data}
        return form.errors, 400

    @app.get("/members")
    def members():
        raise SignInFirst

    @app.get("/moved")
    def moved():
        abort(redirect("/"))

    @app.get("/stock")
    def stock():
        raise StockAway("No stock")

    @app.get("/bad-gateway")
    def bad_gateway():
        abort(502)

    @app.get("/sign-in")
    def sign_in():
        session["seen"] = True
        return "sign in"

    @app.get("/account")
    @login_required
    def account():
        return "account"

    @app.get("/nothing")
    def nothing():
        pass

    @app.get("/late/")
    def late():
        @after_this_request
        def add_late(response):
            response.headers["x-late"] = "1"
            return response

        return "late"

    @app.get("/page")
    def page():
        return render_template_string("{% for x in range(3) %}{{ x }}{% endfor %}{{ request.path }}")

    @app.get("/broken-page")
    def broken_page():
        return render_template_string("{{ 1 / 0 }}")

    @app.get("/stream-page")
    def stream_page():
        return stream_template_string("a{{ request.path }}b")

    @app.get("/stream")
    def stream():
        @stream_with_context
        def parts():
            yield "one"
            if "broken" in request.args:
                raise RuntimeError("No more parts")
            log.info("In a part")
            yield request.path

        return parts(), {"content-type": "text/plain"}

    @app.get("/closing")
    def closing():
        response = Response("done")

        @response.call_on_close
        def send_mail():
            log.info("Sent a mail")
            if "broken" in request_args:
                raise RuntimeError("No mail")

        request_args = request.args.to_dict()
        return response

    @app.get("/file")
    def file():
        return send_file(io.BytesIO(b"0123456789"), mimetype="text/plain", download_name="n.txt", conditional=True)

    @app.get("/async/<int:number>")
    async def later(number):
        if number == 9:
            raise OrderMissing("There is no number")
        return {"number": number}

    @app.get("/thread")
    def thread():
        said = []

        @copy_current_request_context
        def work():
            said.append(request.path)

        worker = threading.Thread(target=work)
        worker.start()
        worker.join()
        return said

    @app.get("/ask-itself")
    def ask_itself():
        inside = app.test_client().get("/orders/9")
        return {"status": inside.status_code, "path": request.path}

    @app.get("/letters/<letter:which>")
    def letter(which):
        return which

    @app.get("/environ")
    def environ():
        # Names with a dot are for the server and everything around the app
        about = {name: value for name, value in request.environ.items() if "." not in name}
        return json.loads(json.dumps(about))

    @app.get("/raw")
    def raw():
        return "", 204

    @app.get("/taken")
    def taken():
        db.session.add(Order(id=1, product="tea"))
        db.session.commit()

    @app.get("/slow")
    def slow():
        time.sleep(0.03)
        return "slow"

    app.add_url_rule("/lambda", "from_lambda", lambda: "lambda")
    app.add_url_rule("/shelves/<name>", view_func=Shelf.as_view("shelf"))
    app.add_url_rule("/pages", view_func=Page.as_view("pages"))

    teas = Blueprint("teas", __name__, url_prefix="/teas")

    @teas.before_request
    def require_tea():
        g.tea = True

    @teas.after_request
    def after_tea(response):
        response.headers["x-tea"] = "1"
        return response

    @teas.errorhandler(StockAway)
    def no_tea(error):
        return "no tea", 410

    @teas.get("/<kind>")
    def tea(kind):
        if kind == "none":
            raise StockAway
        return kind

    app.register_blueprint(teas)

    class Status(Resource):
        def get(self, number):
            if number == 9:
                abort(404)
            if number == 500:
                raise RuntimeError("No status")
            return {"status": number}

    api = Api(app, prefix="/api")
    api.add_resource(Status, "/status/<int:number>")

    app.wsgi_app = DispatcherMiddleware(Report(ProxyFix(app.wsgi_app)), {"/admin": make_admin()})
    return app
