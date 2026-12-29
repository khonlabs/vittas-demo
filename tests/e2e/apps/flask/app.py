import time


@app.before_request
def require_user():
    time.sleep(0.002)


@app.get("/orders/<int:id>")
def find_order(id):
    time.sleep(0.02)
    return {"id": id}
