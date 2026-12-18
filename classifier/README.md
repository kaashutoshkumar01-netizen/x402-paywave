# Image classifier sidecar (real object recognition)

A small service that recognises 1000 everyday object classes (ImageNet-1k: animals, vehicles, food, tools...) with **MobileNetV2** running on ONNX Runtime. Paywave calls it for `/v1/media/classify`.

Honest limits: it knows only the 1000 ImageNet classes (no faces, no people identification, no text reading, no custom labels), it is a small model (about 72% top-1 accuracy on ImageNet), and it can be confidently wrong. Always show the score.

## Run
```
pip install -r requirements.txt
python server.py                 # listens on :8091
python -m unittest test_classifier -v
```
`models/` already holds the model (14 MB, ONNX Model Zoo, Apache-2.0) and the label list. `./download-model.sh` fetches them again.

## Connect to Paywave
In Paywave's `.env`: `CLASSIFIER_URL=http://localhost:8091` (and `CLASSIFIER_TOKEN` if you set one here). The service `/v1/media/classify` then appears in the marketplace. On Render: deploy this folder as a **private service** (`render.yaml` has it) and use its internal address.

## Security
If the classifier is reachable from the internet, set `CLASSIFIER_TOKEN`. Images are limited to 5 MB and are never stored or logged.
