'use strict';
// Pinned face models (OpenCV Model Zoo, ONNX). Shared by scripts/install-face-models.js (download +
// SHA-256 check) and server/camera-faces.js (re-verifies the hash before the first load).
//   YuNet  face_detection_yunet_2023mar    MIT          (detector + 5 landmarks, 0.23 MB)
//   SFace  face_recognition_sface_2021dec  Apache-2.0   (128-d embedding, 37 MB)
const path = require('path');

const MODELS = {
  yunet: {
    file: 'face_detection_yunet_2023mar.onnx',
    url: 'https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx',
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
    size: 232589,
    license: 'MIT',
  },
  sface: {
    file: 'face_recognition_sface_2021dec.onnx',
    url: 'https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx',
    sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    size: 38696353,
    license: 'Apache-2.0',
  },
};

const modelsDir = (root) => path.join(root, 'tools', 'models');

module.exports = { MODELS, modelsDir };
