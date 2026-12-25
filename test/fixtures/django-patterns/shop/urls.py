from django.contrib.admin.views.decorators import staff_member_required
from django.contrib.auth.decorators import login_required, permission_required
from django.urls import include, path
from django.views.decorators.cache import never_cache

from . import views
from .views import Settings

urlpatterns = [
    path("", views.home),
    path("dash/", never_cache(login_required(views.dashboard))),
    path("settings/", staff_member_required(Settings.as_view())),
    path("edit/", permission_required("shop.change_item")(views.edit)),
    # reachable without the wrapper here, so the wrapper on the other URL protects nothing
    path("billing/", login_required(views.billing)),
    path("billing/old/", views.billing),
    path("api/", include("shop.api_urls")),
]
