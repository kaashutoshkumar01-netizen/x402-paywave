"""Run: python -m unittest test_classifier -v   (needs onnxruntime, pillow, numpy)"""
import io
import json
import os
import threading
import unittest
import urllib.error
import urllib.request

import numpy as np
from PIL import Image

import classify

HERE = os.path.dirname(os.path.abspath(__file__))
M = os.path.join(HERE, "models")
IMG = os.path.join(HERE, "test-images")
clf = classify.Classifier(os.path.join(M, "mobilenetv2-12.onnx"), os.path.join(M, "imagenet_labels.txt"))


def read(name):
    with open(os.path.join(IMG, name), "rb") as f:
        return f.read()


class T(unittest.TestCase):
    def test_preprocess_shape_and_range(self):
        x = classify.preprocess(read("chelsea.jpg"))
        self.assertEqual(x.shape, (1, 3, 224, 224)); self.assertEqual(x.dtype, np.float32)
        self.assertTrue(-3 < float(x.min()) and float(x.max()) < 3)

    def test_softmax_and_topk(self):
        p = classify.softmax(np.array([1.0, 2.0, 3.0], dtype=np.float32))
        self.assertAlmostEqual(float(p.sum()), 1.0, places=5)
        self.assertEqual(classify.top_k(p, ["a", "b", "c"], 2)[0]["label"], "c")

    def test_a_cat_photo_is_recognised_as_a_cat(self):
        top = [p["label"].lower() for p in clf.classify(read("chelsea.jpg"))]
        self.assertTrue(any(w in " ".join(top) for w in ("cat", "tabby", "lynx", "tiger", "persian", "siamese")), top)

    def test_a_coffee_photo_is_recognised_as_coffee_related(self):
        top = [p["label"].lower() for p in clf.classify(read("coffee.jpg"))]
        self.assertTrue(any(w in " ".join(top) for w in ("espresso", "cup", "coffee", "mug", "eggnog", "soup", "plate", "consomme", "pot")), top)

    def test_scores_are_probabilities_in_descending_order(self):
        r = clf.classify(read("chelsea.jpg"), 5)
        self.assertEqual(len(r), 5); s = [p["score"] for p in r]
        self.assertEqual(s, sorted(s, reverse=True)); self.assertTrue(0 < s[0] <= 1)

    def test_transparent_png_and_tiny_images_work_and_garbage_fails(self):
        buf = io.BytesIO(); Image.new("RGBA", (30, 20), (255, 0, 0, 128)).save(buf, "PNG")
        self.assertEqual(len(clf.classify(buf.getvalue())), 5)
        with self.assertRaises(Exception):
            clf.classify(b"not an image")

    def test_http_server(self):
        os.environ["CLASSIFIER_TOKEN"] = "secret"
        import server
        srv = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        def post(data, token="secret"):
            req = urllib.request.Request(base + "/classify", data=data, method="POST", headers={"authorization": f"Bearer {token}"} if token else {})
            try:
                with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read())
            except urllib.error.HTTPError as e: return e.code, json.loads(e.read())
        try:
            self.assertEqual(post(read("chelsea.jpg"))[0], 200)
            self.assertEqual(post(read("chelsea.jpg"), token="wrong")[0], 401)
            self.assertEqual(post(read("chelsea.jpg"), token=None)[0], 401)
            self.assertEqual(post(b"junk")[0], 422)
            self.assertEqual(post(b"")[0], 413)
            with urllib.request.urlopen(base + "/health") as r: self.assertTrue(json.loads(r.read())["ok"])
        finally:
            srv.shutdown()


if __name__ == "__main__":
    unittest.main()
