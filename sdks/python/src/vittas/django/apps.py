from django.apps import AppConfig


class VittasConfig(AppConfig):
    name = "vittas.django"
    label = "vittas"
    verbose_name = "Vittas"

    def ready(self) -> None:
        from vittas._django.setup import measure_app

        measure_app()
