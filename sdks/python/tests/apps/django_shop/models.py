from django.db import models


class Order(models.Model):
    product = models.CharField(max_length=10)
    amount = models.IntegerField()
    email = models.CharField(max_length=50, unique=True, null=True)

    class Meta:
        app_label = "django_shop"
