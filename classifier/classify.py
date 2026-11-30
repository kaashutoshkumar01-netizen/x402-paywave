"""Image classification with MobileNetV2 (ImageNet-1k, 1000 everyday classes) through ONNX Runtime.
Pure functions so they can be tested: preprocess() -> softmax() -> top_k()."""
import io
import numpy as np
from PIL import Image

MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


def preprocess(data: bytes) -> np.ndarray:
    img = Image.open(io.BytesIO(data))
    img.load()
    img = img.convert("RGB")
    w, h = img.size
    scale = 256 / min(w, h)
    img = img.resize((max(224, round(w * scale)), max(224, round(h * scale))), Image.BILINEAR)
    w, h = img.size
    left, top = (w - 224) // 2, (h - 224) // 2
    img = img.crop((left, top, left + 224, top + 224))
    arr = (np.asarray(img, dtype=np.float32) / 255.0 - MEAN) / STD
    return arr.transpose(2, 0, 1)[None, ...].astype(np.float32)


def softmax(x: np.ndarray) -> np.ndarray:
    e = np.exp(x - np.max(x))
    return e / e.sum()


def top_k(probs: np.ndarray, labels: list, k: int = 5) -> list:
    idx = np.argsort(-probs)[:k]
    return [{"label": labels[i], "score": round(float(probs[i]), 4)} for i in idx]


class Classifier:
    def __init__(self, model_path: str, labels_path: str):
        import onnxruntime as ort
        self.session = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
        self.input_name = self.session.get_inputs()[0].name
        with open(labels_path, encoding="utf-8") as f:
            self.labels = [line.strip() for line in f if line.strip()]
        if len(self.labels) != 1000:
            raise ValueError(f"expected 1000 labels, found {len(self.labels)}")

    def classify(self, data: bytes, k: int = 5) -> list:
        logits = self.session.run(None, {self.input_name: preprocess(data)})[0][0]
        return top_k(softmax(logits), self.labels, k)
