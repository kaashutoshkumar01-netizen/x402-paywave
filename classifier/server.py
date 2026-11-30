"""Small HTTP service around the classifier. No web framework: only the standard library.
  POST /classify   body = raw image bytes (JPEG, PNG, WebP, GIF), max 5 MB   ->  {"predictions":[{label,score}...]}
  GET  /health
Set CLASSIFIER_TOKEN to require 'Authorization: Bearer <token>' (do this when it is reachable from the internet).
Run: python server.py   (PORT, MODEL_PATH, LABELS_PATH are optional environment variables)"""
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from classify import Classifier

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_BYTES = 5 * 1024 * 1024
TOKEN = os.environ.get("CLASSIFIER_TOKEN", "")
MODEL_NAME = "MobileNetV2 (ImageNet-1k, ONNX)"
clf = Classifier(os.environ.get("MODEL_PATH", os.path.join(HERE, "models", "mobilenetv2-12.onnx")),
                 os.environ.get("LABELS_PATH", os.path.join(HERE, "models", "imagenet_labels.txt")))


class Handler(BaseHTTPRequestHandler):
    def _send(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, {"ok": True, "model": MODEL_NAME})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/classify":
            return self._send(404, {"error": "not found"})
        if TOKEN and not hmac.compare_digest(self.headers.get("authorization", ""), f"Bearer {TOKEN}"):
            return self._send(401, {"error": "unauthorized"})
        length = int(self.headers.get("content-length") or 0)
        if length <= 0 or length > MAX_BYTES:
            return self._send(413, {"error": "image must be 1 byte to 5 MB"})
        data = self.rfile.read(length)
        try:
            preds = clf.classify(data)
        except Exception:
            return self._send(422, {"error": "could not read that image"})
        self._send(200, {"predictions": preds, "model": MODEL_NAME})

    def log_message(self, *args):  # keep logs free of request details
        pass


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8091"))
    print(f"Classifier listening on :{port} ({MODEL_NAME})")
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
