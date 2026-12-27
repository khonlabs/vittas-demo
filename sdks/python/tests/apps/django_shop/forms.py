from django import forms

from .models import Order


class OrderForm(forms.ModelForm):
    class Meta:
        model = Order
        fields = ("product", "amount")

    def clean_amount(self):
        if self.cleaned_data["amount"] > 50:
            raise forms.ValidationError("Too many", code="too_many")
        return self.cleaned_data["amount"]
