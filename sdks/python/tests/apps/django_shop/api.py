"""The same shop with Django REST Framework."""

from rest_framework import serializers
from rest_framework.authentication import BaseAuthentication
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.permissions import AllowAny, BasePermission, IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import BaseThrottle
from rest_framework.views import APIView, exception_handler
from rest_framework.viewsets import ModelViewSet

from .models import Order


def answer_problem(error, context):
    return exception_handler(error, context)


class Key(BaseAuthentication):
    def authenticate(self, request):
        key = request.headers.get("x-key")
        if key == "wrong":
            raise AuthenticationFailed
        return (key, None) if key else None

    def authenticate_header(self, request):
        return "Key"


class IsAdmin(BasePermission):
    def has_permission(self, request, view):
        return request.user == "admin"


class IsOwner(BasePermission):
    def has_object_permission(self, request, view, obj):
        return obj.product != "secret"


class Slowly(BaseThrottle):
    def allow_request(self, request, view):
        return "x-often" not in request.headers


class OrderSerializer(serializers.ModelSerializer):
    neighbours = serializers.SerializerMethodField()

    class Meta:
        model = Order
        fields = ("id", "product", "amount", "email", "neighbours")

    def get_neighbours(self, order):
        return Order.objects.filter(product=order.product).count()

    def validate_amount(self, amount):
        if amount > 50:
            raise serializers.ValidationError("Too many", code="too_many")
        return amount


class OrderViewSet(ModelViewSet):
    queryset = Order.objects.order_by("id")
    serializer_class = OrderSerializer
    authentication_classes = (Key,)
    throttle_classes = (Slowly,)

    def get_permissions(self):
        return [IsAdmin()] if self.action == "destroy" else [AllowAny(), IsOwner()]


class IsOpen(BasePermission):
    @staticmethod
    def has_permission(request, view):
        return "x-late" not in request.headers


class Hours(APIView):
    """Makes the request by itself, as the views of `adrf` do."""

    permission_classes = (IsOpen,)

    def initialize_request(self, request, *args, **kwargs):
        return Request(request, authenticators=self.get_authenticators())

    def get(self, request):
        return Response({"opens": 9})


class Status(APIView):
    permission_classes = (IsAuthenticated,)

    def get(self, request):
        return Response({"is_open": True})


@api_view(["GET", "POST"])
@permission_classes([AllowAny])
def check_order(request):
    if request.method == "GET":
        raise RuntimeError("the api broke")
    serializer = OrderSerializer(data=request.data, many=isinstance(request.data, list))
    if not serializer.is_valid():
        return Response({"problems": len(serializer.errors)}, status=422)
    return Response(serializer.validated_data)


class ShelfSerializer(serializers.Serializer):
    amounts = serializers.DictField(child=serializers.IntegerField())
    orders = OrderSerializer(many=True)


@api_view(["POST"])
@permission_classes([AllowAny])
def check_shelf(request):
    serializer = ShelfSerializer(data=request.data)
    return Response(serializer.is_valid(raise_exception="raise" in request.query_params), status=400)
