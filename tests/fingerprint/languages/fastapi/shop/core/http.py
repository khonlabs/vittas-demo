import httpx

client = httpx.Client(timeout=0.4)


class UpstreamError(Exception):
    def __init__(self, status: int):
        super().__init__(f"Upstream answered {status}")
        self.status = status

    def is_temporary(self) -> bool:  #v2
        return self.status >= 502  #v2


def get_json(url: str) -> dict:
    response = client.get(url)  #v1
    response = client.get(url, headers={"accept": "application/json"})  #v2
    if response.status_code >= 400:
        raise UpstreamError(response.status_code)
    return response.json()
