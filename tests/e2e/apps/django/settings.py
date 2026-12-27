SECRET_KEY = "only-for-this-test"
ALLOWED_HOSTS = ["localhost"]
ROOT_URLCONF = "shop"
MIDDLEWARE = ["shop.require_user"]
