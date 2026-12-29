"""How the settings are read, from code, from variables and from `.env`."""

from pathlib import Path

import pytest

from vittas._send.settings import Options, Settings, _read_file


def settings(options: Options | None = None, **env: str) -> Settings:
    return Settings(options or {}, env)


@pytest.mark.parametrize(
    ("line", "value"),
    [
        ("OTEL_SERVICE_NAME=shop", "shop"),
        ("  export OTEL_SERVICE_NAME = shop  ", "shop"),
        ("OTEL_SERVICE_NAME='tea house'", "tea house"),
        ('OTEL_SERVICE_NAME="tea # house" # the name', "tea # house"),
        ("OTEL_SERVICE_NAME=shop # the name", "shop"),
        ("OTEL_SERVICE_NAME=shop#1", "shop#1"),
        ("OTEL_SERVICE_NAME=", ""),
        ("OTEL_SERVICE_NAME= # not yet", ""),
        ("\ufeffOTEL_SERVICE_NAME=shop", "shop"),
    ],
)
def test_env_files_are_read_the_way_people_write_them(tmp_path: Path, line: str, value: str) -> None:
    file = tmp_path / ".env"
    file.write_text(f"{line}\nPASSWORD=hunter2\n#OTEL_LOGS_EXPORTER=none\n", encoding="utf-8")
    assert _read_file(file) == {"OTEL_SERVICE_NAME": value}


def test_an_env_file_that_cannot_be_read_says_nothing(tmp_path: Path) -> None:
    assert _read_file(tmp_path) == {}
    assert _read_file(tmp_path / ".env") == {}
    (tmp_path / ".env").write_bytes(b"\xff\xfe\nOTEL_SERVICE_NAME=shop\n")
    assert _read_file(tmp_path / ".env") == {"OTEL_SERVICE_NAME": "shop"}


@pytest.mark.parametrize(
    "address",
    ["http://vittas:4318", "http://vittas:4318/", "http://vittas:4318/v1/traces", " http://vittas:4318/v1/logs/ "],
)
def test_an_address_can_be_copied_with_the_path_of_one_kind_of_data(address: str) -> None:
    given = settings(OTEL_EXPORTER_OTLP_ENDPOINT=address)
    assert given.endpoint("traces") == "http://vittas:4318/v1/traces"
    assert given.endpoint("metrics") == "http://vittas:4318/v1/metrics"


def test_an_address_in_code_wins_over_every_variable() -> None:
    env = {"OTEL_EXPORTER_OTLP_TRACES_ENDPOINT": "http://other/own"}
    assert settings(**env).endpoint("traces") == "http://other/own"
    assert settings({"endpoint": "https://vittas/otlp"}, **env).endpoint("traces") == "https://vittas/otlp/v1/traces"


@pytest.mark.parametrize("address", ["vittas:4318", "http://", "ftp://vittas", "http://vittas:80a", "http://vittas:0"])
def test_an_address_that_cannot_work_is_refused_at_the_start(address: str) -> None:
    with pytest.raises(ValueError, match="is not an address"):
        settings({"endpoint": address}).endpoint("traces")


def test_the_key_is_found_whichever_variable_has_it() -> None:
    assert settings(OTEL_EXPORTER_OTLP_HEADERS="a=b, X-Vittas-Key = key%2B1 ").api_key == "key+1"
    both = settings(OTEL_EXPORTER_OTLP_HEADERS="a=b", OTEL_EXPORTER_OTLP_TRACES_HEADERS="x-vittas-key=key")
    assert both.api_key == "key"
    assert settings({"api_key": "own\n"}, OTEL_EXPORTER_OTLP_HEADERS="x-vittas-key=key").api_key == "own"
    assert settings().api_key == ""


@pytest.mark.parametrize("key", ["two words", "ke\ny", "กุญแจ"])
def test_a_key_that_no_header_can_carry_is_refused_without_showing_it(key: str) -> None:
    with pytest.raises(ValueError, match="Copy it again") as refused:
        _ = settings({"api_key": key}).api_key
    assert key not in str(refused.value)


def test_layers_that_do_not_exist_are_left_out() -> None:
    given: Options = {"layers": {"get_tenant": "guard", "get_user": "gaurd"}}  # type: ignore[typeddict-item]
    assert settings(given).layers == {"get_tenant": "guard"}
    assert settings({"layers": "guard"}).layers == {}  # type: ignore[typeddict-item]
