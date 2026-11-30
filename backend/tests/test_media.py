from io import BytesIO

from PIL import Image

from app import media
from .conftest import csrf_headers
from .test_api import make_post, put_topic


def png_bytes():
    out = BytesIO()
    Image.new("RGB", (40, 30), (100, 140, 180)).save(out, "PNG")
    return out.getvalue()


def test_image_upload_and_publication(registered, monkeypatch, tmp_path):
    monkeypatch.setattr(media, "UPLOAD_DIR", tmp_path)
    headers = {**csrf_headers(registered), "Content-Type": "image/png"}
    response = registered.post("/api/v1/uploads", content=png_bytes(), headers=headers)
    assert response.status_code == 201, response.text
    url = response.json()["url"]
    image = registered.get(url)
    assert image.status_code == 200
    assert image.headers["content-type"] == "image/webp"
    assert image.headers["x-content-type-options"] == "nosniff"
    with Image.open(BytesIO(image.content)) as decoded:
        assert decoded.format == "WEBP" and decoded.size == (40, 30)
    put_topic(registered)
    post = make_post(registered, cover_url=url, content_md=f"![Фото]({url})")
    assert post.status_code == 201
    assert post.json()["cover_url"] == url
    assert url in post.json()["content_md"]
    assert registered.get("/api/v1/uploads/not-an-image").status_code == 404


def test_upload_requires_auth_and_csrf(client, registered, monkeypatch, tmp_path):
    monkeypatch.setattr(media, "UPLOAD_DIR", tmp_path)
    # The registered fixture shares the client; temporarily omit cookies.
    cookies = dict(client.cookies)
    client.cookies.clear()
    assert (
        client.post(
            "/api/v1/uploads", content=png_bytes(), headers={"Content-Type": "image/png"}
        ).status_code
        == 401
    )
    for name, value in cookies.items():
        client.cookies.set(name, value)
    assert (
        client.post(
            "/api/v1/uploads", content=png_bytes(), headers={"Content-Type": "image/png"}
        ).status_code
        == 403
    )
    assert not list(tmp_path.iterdir())


def test_invalid_uploads(registered, monkeypatch, tmp_path):
    monkeypatch.setattr(media, "UPLOAD_DIR", tmp_path)
    headers = {**csrf_headers(registered), "Content-Type": "image/png"}
    assert (
        registered.post("/api/v1/uploads", content=b"not an image", headers=headers).status_code
        == 415
    )
    assert (
        registered.post(
            "/api/v1/uploads",
            content=png_bytes(),
            headers={**headers, "Content-Type": "image/jpeg"},
        ).status_code
        == 415
    )
    assert (
        registered.post(
            "/api/v1/uploads", content=b"a" * (media.MAX_BYTES + 1), headers=headers
        ).status_code
        == 413
    )
    monkeypatch.setattr(media, "MAX_PIXELS", 100)
    assert (
        registered.post("/api/v1/uploads", content=png_bytes(), headers=headers).status_code == 413
    )
    assert not list(tmp_path.iterdir())
