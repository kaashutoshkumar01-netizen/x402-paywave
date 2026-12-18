#!/bin/sh
# Re-download the model if you deleted it. Source: the ONNX Model Zoo (Apache-2.0), MobileNetV2-12 (ImageNet).
# Labels: pytorch/hub imagenet_classes.txt (1000 lines, one per ImageNet-1k class).
set -e
mkdir -p models
curl -fL -o models/mobilenetv2-12.onnx https://media.githubusercontent.com/media/onnx/models/main/validated/vision/classification/mobilenet/model/mobilenetv2-12.onnx
curl -fL -o models/imagenet_labels.txt https://raw.githubusercontent.com/pytorch/hub/master/imagenet_classes.txt
