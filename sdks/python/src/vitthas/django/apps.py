from django.apps import AppConfig


class VitthasConfig(AppConfig):
    name = "vitthas.django"
    label = "vitthas"
    verbose_name = "Vitthas"

    def ready(self) -> None:
        from vitthas._django.setup import measure_app

        measure_app()
