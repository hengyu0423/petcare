import contextlib
import json
import os
import queue
import time
import threading
from datetime import datetime
from pathlib import Path

# 強制 RTSP 使用 TCP 傳輸，配合路由器設定並避免跨網路畫面花屏或斷線
os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = "rtsp_transport;tcp"
# 限制執行緒數：不放的話 OpenCV/FFmpeg + PyTorch 會各開一堆執行緒，
# 兩個攝影機同時跑就把 CPU 吃滿（實測每個 process 用到 7 核心）
for _var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[_var] = os.environ.get(_var, "2")

import cv2
import numpy as np
import requests
import torch
import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from ultralytics import YOLO

# 程式層級再限制一次（環境變數在某些版本不會生效）
cv2.setNumThreads(2)
torch.set_num_threads(2)

# ==========================================
# 1. 基本設定
# ==========================================
CAMERA_SOURCE = "rtsp://nigelchen:Nigel123@nigel-petcam.asuscomm.com:8554/stream2"

# YOLO 執行裝置：auto = 有 NVIDIA 顯卡就用 GPU（cuda），沒有就退回 CPU
YOLO_DEVICE = os.environ.get("PET_YOLO_DEVICE", "auto")
model = YOLO("./runs/petv1/weights/best.pt")

if YOLO_DEVICE == "auto":
    YOLO_DEVICE = "cuda" if torch.cuda.is_available() else "cpu"

try:
    model.to(YOLO_DEVICE)
    print(f"模型載入完成！執行裝置：{model.device}")
except Exception as err:
    print(f"⚠️ 無法使用 {YOLO_DEVICE}，退回 CPU：", err)
    YOLO_DEVICE = "cpu"
    model.to("cpu")
    print(f"模型載入完成！執行裝置：{model.device}")

# 類別設定：0 = cats, 1 = dogs
PET_CLASSES = [0, 1]

# 只有貓（class 0）會建立如廁紀錄
CAT_CLASS = 0

CONF_THRESHOLD = float(os.environ.get("PET_CONF", "0.55"))

# Node.js 後端 API 網址
PET_API_URL = os.environ.get("PET_API_URL", "http://localhost:4000")
CAMERA_ID = os.environ.get("PET_CAM_ID", "cam2")
CAMERA_NAME = os.environ.get("PET_CAM_NAME", "Camera 2 · 貓砂盆")
STATS_REFRESH_SECONDS = 10  # 多久跟後端同步一次今日統計

# 給網頁即時監控用的影像服務（跟 main.py 的 8000 分開，避免搶同一個 port）
CAMERA_API_HOST = os.environ.get("PET_CAM_TWO_HOST", "0.0.0.0")
CAMERA_API_PORT = int(os.environ.get("PET_CAM_TWO_PORT", "8001"))

# CPU 用量調整（跟 main.py 一樣）
# YOLO 計算量大約和 imgsz 平方成正比：640 → 416 約省 58%，→ 320 約省 75%
YOLO_IMGSZ = int(os.environ.get("PET_YOLO_IMGSZ", "640"))
STREAM_WIDTH = int(os.environ.get("PET_STREAM_WIDTH", "0"))  # 0 = 不縮小，保留原始 1280x720
STREAM_QUALITY = int(os.environ.get("PET_STREAM_QUALITY", "95"))

# 處理幀率：預設不限速（原始行為）；只有 CPU 太高時才設 PET_PROCESS_FPS 限制
PROCESS_FPS = float(os.environ.get("PET_PROCESS_FPS", "0"))
FRAME_INTERVAL = 1.0 / PROCESS_FPS if PROCESS_FPS > 0 else 0

# ==========================================
# 1-1. 如廁偵測的把關條件
#
# 原本只要任何一幀偵測到「貓」就立刻算進入，所以：
#   人走過貓砂盆前、開關燈／紅外切換造成的畫面變化、
#   貓只是路過，都會產生一筆停留 0～2 秒的紀錄，
#   而這些紀錄又會被推估成「尿尿」，導致次數明顯偏高。
#
# 現在要建立一筆紀錄，必須同時通過下面幾關：
#   位置（貓砂盆範圍）→ 框的大小／比例 → 連續停留時間，
#   而且不能在開關燈的暫停期間；
#   結束一次則要連續離開超過 ABSENCE_COOLDOWN 秒。
# ==========================================

# (1) 位置：貓的框必須主要落在貓砂盆範圍內（人走過去、貓路過都不算）
#     格式是正規化座標 [x1, y1, x2, y2]（0~1）。
#     用環境變數 LITTER_BOX_ROI="0.30,0.45,0.85,1.00" 指定，
#     或直接編輯 litter_box_roi.json（格式 [x1, y1, x2, y2]，0~1），
#     下次啟動自動讀取。
ROI_FILE = Path(__file__).resolve().parent / "litter_box_roi.json"


def load_roi():
    # 環境變數優先，其次讀 litter_box_roi.json
    raw = os.environ.get("LITTER_BOX_ROI", "").strip()

    if not raw and ROI_FILE.exists():
        try:
            with open(ROI_FILE, "r", encoding="utf-8") as file:
                value = json.load(file)
            if isinstance(value, list) and len(value) == 4:
                return [float(item) for item in value]
        except Exception as err:
            print("讀取 litter_box_roi.json 失敗：", err)
        return None

    if raw:
        try:
            value = [float(item) for item in raw.replace(";", ",").split(",")]
            return value if len(value) == 4 else None
        except ValueError:
            print("LITTER_BOX_ROI 格式不正確，已忽略。")

    return None


LITTER_BOX_ROI = load_roi()

ROI_OVERLAP_MIN = float(os.environ.get("PET_ROI_OVERLAP", "0.4"))  # 至少 40% 落在貓砂盆內

# (2) 大小與比例：陰影、衣服、遠處小物件的框通常過小、過大或過長
MIN_BOX_AREA_RATIO = 0.002  # 至少佔畫面 0.2%
# 鏡頭離貓砂盆很近，貓貼著鏡頭時框本來就會很大（可能超過畫面 60%）。
# 原本 0.60 會把這種正常情況當成「人貼鏡頭」擋掉，導致永遠不記錄如廁。
# 放寬到 0.95（幾乎整個畫面都算），可用 PET_MAX_BOX_AREA 調整。
MAX_BOX_AREA_RATIO = float(
    os.environ.get("PET_MAX_BOX_AREA", "0.95")
)
MIN_BOX_ASPECT = 0.35       # 寬 / 高
MAX_BOX_ASPECT = float(
    os.environ.get("PET_MAX_BOX_ASPECT", "6.0")
)  # 貓貼鏡頭時框可能很寬，放寬避免被當成 bad_shape 擋掉

# (3) 連續停留：至少連續 MIN_DWELL_SECONDS 秒都看到貓才算進入一次
#     人走過去通常 1～3 秒、單幀誤判更短，都不會進資料庫
MIN_DWELL_SECONDS = float(os.environ.get("PET_MIN_DWELL", "6"))

# (4) 離開判定：貓離開超過 ABSENCE_COOLDOWN 秒才算結束一次
#     原本 5 秒太短，中途漏偵測會被拆成好幾筆
ABSENCE_COOLDOWN = float(os.environ.get("PET_ABSENCE_COOLDOWN", "15"))

# 連續偵測允許中斷幾秒（貓被遮擋、瞬間畫面雜訊）
DETECTION_GAP_SECONDS = 2.0

# 開關燈／紅外切換時畫面亮度會瞬間大變化，這段時間不建立新紀錄
LIGHT_CHANGE_DELTA = 28.0
LIGHT_CHANGE_HOLD_SECONDS = 3.0

# ==========================================
# 1-2. 偵測模式
#
#   yolo   = 只靠 YOLO 認出「貓」才算（原本行為）
#   motion = 不看物種，只要貓砂盆範圍裡有東西佔據就算（預設）
#   any    = 兩者任一成立就算
#
# 貓貼著鏡頭、夜視灰階這種 YOLO 認不出來的畫面，靠 motion 補。
# 用環境變數 PET_DETECT_MODE 切換。
# ==========================================
DETECT_MODE = os.environ.get("PET_DETECT_MODE", "motion").strip().lower()
if DETECT_MODE not in ("yolo", "motion", "any"):
    print(f"⚠️ 未知的 PET_DETECT_MODE={DETECT_MODE}，改用 motion")
    DETECT_MODE = "motion"

# 佔據偵測參數
# 和背景差多少才算「不一樣」（0~255，IR 雜訊大就調高）
OCCUPANCY_PIXEL_DELTA = int(os.environ.get("PET_OCCUPANCY_DELTA", "30"))
# ROI 內有多少比例和背景不同才算有東西（0~1）
OCCUPANCY_ENTER_RATIO = float(os.environ.get("PET_OCCUPANCY_ENTER", "0.08"))
OCCUPANCY_EXIT_RATIO = float(os.environ.get("PET_OCCUPANCY_EXIT", "0.04"))
# 沒東西時背景更新的速度（越大越能適應光線變化，也越容易忽略慢速物體）
OCCUPANCY_BG_ALPHA = float(os.environ.get("PET_OCCUPANCY_ALPHA", "0.02"))
# 啟動後先學背景幾秒，這段時間不觸發
OCCUPANCY_WARMUP_SECONDS = float(os.environ.get("PET_OCCUPANCY_WARMUP", "3"))
# 連續佔據超過這麼久就重建背景（避免啟動時貓就在裡面、或場景永久改變後卡住）
OCCUPANCY_MAX_PRESENT_SECONDS = float(
    os.environ.get("PET_OCCUPANCY_MAX_PRESENT", "1800")
)

# 截圖樣品：判定進入／離開時各存一張，用來看偵測有沒有抓對。
# 只存到本機 snapshots 資料夾，不進資料庫，覺得佔空間可以直接刪。
SNAPSHOT_ENABLED = os.environ.get("PET_SNAPSHOTS", "1") != "0"
SNAPSHOT_DIR = Path(
    os.environ.get("PET_SNAPSHOT_DIR", str(Path(__file__).resolve().parent / "snapshots"))
)

# 除錯樣品：把「被擋掉的偵測」也存到 snapshots/cam2/_rejected，
# 用來看把關是不是太嚴（例如貓砂盆範圍框歪了、貓被當成太大框）。
# 每 DEBUG_SNAPSHOT_INTERVAL_SECONDS 秒最多存一張，不會塞爆資料夾。
DEBUG_SNAPSHOTS = os.environ.get("PET_DEBUG_SNAPSHOTS", "1") != "0"
DEBUG_SNAPSHOT_INTERVAL_SECONDS = float(
    os.environ.get("PET_DEBUG_SNAPSHOT_INTERVAL", "20")
)

# 至少看到幾秒才被當成「被擋掉的短暫停」存圖（單幀閃爍太雜，不存）
REJECTED_SNAPSHOT_MIN_SECONDS = 1.0

# ==========================================
# 2. 後端同步
#
# 進入 → POST /api/litter-box/enter   （後端建立一筆紀錄）
# 離開 → POST /api/litter-box/leave   （後端補上離開時間與停留秒數）
#
# 用單一 worker + queue 依序送出，確保 enter 一定比 leave 先到後端。
# ==========================================

_request_queue = queue.Queue()


def _worker():
    while True:
        path, payload = _request_queue.get()
        try:
            requests.post(
                f"{PET_API_URL}{path}",
                json=payload,
                timeout=2.0
            )
        except Exception:
            # 後端尚未開啟時略過錯誤，確保監控視窗不卡頓
            pass
        finally:
            _request_queue.task_done()


threading.Thread(target=_worker, daemon=True).start()


def now_iso():
    # 帶時區的 ISO 時間，後端直接存進 timestamptz，不會有時差問題
    return datetime.now().astimezone().isoformat()


def iso_at(timestamp):
    # 進入時間要用「第一次看到貓的時間」，不是通過把關條件的時間，
    # 否則每次都會少算 MIN_DWELL_SECONDS 那麼多秒
    return datetime.fromtimestamp(timestamp).astimezone().isoformat()


def post_enter(entered_at=None):
    _request_queue.put((
        "/api/litter-box/enter",
        {
            "cameraId": CAMERA_ID,
            "petType": "cat",
            "enteredAt": entered_at or now_iso()
        }
    ))


def post_leave():
    _request_queue.put((
        "/api/litter-box/leave",
        {
            "cameraId": CAMERA_ID,
            "exitedAt": now_iso()
        }
    ))


# 今日統計（由背景執行緒定期更新，只拿來顯示）
today_stats = {
    "catCount": 0,
    "urine24h": 0,
    "poop24h": 0,
    "isPresent": False,
    "level": "unknown"
}
stats_lock = threading.Lock()


def refresh_stats():
    try:
        res = requests.get(
            f"{PET_API_URL}/api/litter-box",
            params={"cameraId": CAMERA_ID},
            timeout=1.5
        )
        data = res.json()
        assessment = data.get("assessment") or {}
        with stats_lock:
            today_stats["catCount"] = data.get("catCount", 0)
            today_stats["urine24h"] = data.get("urine24h", 0)
            today_stats["poop24h"] = data.get("poop24h", 0)
            today_stats["isPresent"] = data.get("isPresent", False)
            today_stats["level"] = assessment.get("label", "unknown")
    except Exception:
        pass


def stats_loop():
    while True:
        refresh_stats()
        time.sleep(STATS_REFRESH_SECONDS)


def send_leave_sync():
    # 離開程式時同步送出一次，避免資料庫留下一筆永遠開著的紀錄
    try:
        requests.post(
            f"{PET_API_URL}/api/litter-box/leave",
            json={"cameraId": CAMERA_ID, "exitedAt": now_iso()},
            timeout=2.0
        )
    except Exception:
        pass


# ==========================================
# 2-1. 把關條件的判斷函式
# ==========================================

def box_in_roi(box, frame_w, frame_h):
    """貓的框與貓砂盆範圍的重疊比例是否夠高。"""
    if LITTER_BOX_ROI is None:
        return True  # 還沒設定貓砂盆範圍時，退回整個畫面

    x1, y1, x2, y2 = box
    box_area = (x2 - x1) * (y2 - y1)

    rx1 = LITTER_BOX_ROI[0] * frame_w
    ry1 = LITTER_BOX_ROI[1] * frame_h
    rx2 = LITTER_BOX_ROI[2] * frame_w
    ry2 = LITTER_BOX_ROI[3] * frame_h

    overlap_w = max(0.0, min(x2, rx2) - max(x1, rx1))
    overlap_h = max(0.0, min(y2, ry2) - max(y1, ry1))

    return (overlap_w * overlap_h) / box_area >= ROI_OVERLAP_MIN


def box_reject_reason(box, frame_w, frame_h):
    """通過大小／位置檢查時回傳 None，否則回傳原因（給除錯檔名用）。"""
    x1, y1, x2, y2 = box

    width = x2 - x1
    height = y2 - y1

    if width <= 0 or height <= 0:
        return "bad_box"

    area_ratio = (width * height) / float(frame_w * frame_h)

    if area_ratio < MIN_BOX_AREA_RATIO:
        return "too_small"

    if area_ratio > MAX_BOX_AREA_RATIO:
        return "too_large"

    if not MIN_BOX_ASPECT <= width / height <= MAX_BOX_ASPECT:
        return "bad_shape"

    if not box_in_roi(box, frame_w, frame_h):
        return "outside_box"

    return None


def find_cat_box(results, frame_w, frame_h):
    """
    從辨識結果中找貓框。

    回傳 ((x1, y1, x2, y2), 信心度, 被擋掉的原因)：
      通過所有條件 → (框, 信心度, None)
      有貓但被擋掉 → (None, 信心度, 原因)   例：outside_box / too_small
      畫面裡沒有貓 → (None, 0.0, None)
    """
    boxes = results[0].boxes

    if boxes is None or len(boxes) == 0:
        return None, 0.0, None

    best_box = None
    best_conf = 0.0

    rejected_box = None
    rejected_conf = 0.0
    rejected_reason = None

    for box in boxes:
        if int(box.cls[0]) != CAT_CLASS:
            continue

        conf = float(box.conf[0])
        candidate = tuple(float(value) for value in box.xyxy[0])
        reason = box_reject_reason(candidate, frame_w, frame_h)

        if reason is None:
            if conf > best_conf:
                best_conf = conf
                best_box = candidate
        elif conf > rejected_conf:
            rejected_conf = conf
            rejected_box = candidate
            rejected_reason = reason

    if best_box is not None:
        return best_box, best_conf, None

    if rejected_box is not None:
        return None, rejected_conf, rejected_reason

    return None, 0.0, None


def save_snapshot(annotated_frame, visit_started_at, stage, folder_suffix=""):
    """
    存一張當下的畫面當樣品。

    正式樣品（進入/離開是同一個前綴，方便對照）：
      snapshots/cam2/2026-11-18/visit_20261118_153005_enter.jpg
      snapshots/cam2/2026-11-18/visit_20261118_153005_leave.jpg

    被擋掉的除錯樣品（folder_suffix="_rejected"，檔名附原因）：
      snapshots/cam2/_rejected/2026-11-18/reject_20261118_153005_outside_box.jpg

    存的是有畫框與貓砂盆範圍的畫面，比較看得出偵測有沒有抓對。
    """
    if not SNAPSHOT_ENABLED:
        return None

    started = datetime.fromtimestamp(visit_started_at)
    folder = SNAPSHOT_DIR / CAMERA_ID / folder_suffix / started.strftime("%Y-%m-%d")

    if stage == "enter" or stage == "leave":
        name = f"visit_{started.strftime('%Y%m%d_%H%M%S')}_{stage}.jpg"
    else:
        name = f"reject_{started.strftime('%Y%m%d_%H%M%S')}_{stage}.jpg"

    try:
        folder.mkdir(parents=True, exist_ok=True)

        path = folder / name
        cv2.imwrite(str(path), annotated_frame)

        return path

    except Exception as err:
        print("截圖存檔失敗：", err)
        return None


def log_snapshot(visit_started_at, now, stage, path):
    """把樣品記到 snapshots/_log.csv，方便之後對照時間與停留秒數。"""
    if not SNAPSHOT_ENABLED or path is None:
        return

    log_file = SNAPSHOT_DIR / "_log.csv"
    is_new_file = not log_file.exists()

    try:
        with open(log_file, "a", encoding="utf-8") as file:
            if is_new_file:
                file.write("寫入時間,攝影機,階段,開始時間,停留秒數,檔案\n")

            file.write(
                ",".join([
                    now_iso(),
                    CAMERA_ID,
                    stage,
                    iso_at(visit_started_at),
                    str(int(now - visit_started_at)),
                    str(path),
                ])
                + "\n"
            )
    except Exception as err:
        print("寫截圖紀錄失敗：", err)


def frame_brightness(frame):
    """整張畫面的平均亮度，用來判斷是不是開關燈或紅外切換。"""
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    small = cv2.resize(gray, (80, 45))

    return float(small.mean())


def draw_roi(frame):
    """把貓砂盆範圍畫在畫面上，方便確認位置有沒有抓對。"""
    if LITTER_BOX_ROI is None:
        return

    frame_h, frame_w = frame.shape[:2]

    point1 = (int(LITTER_BOX_ROI[0] * frame_w), int(LITTER_BOX_ROI[1] * frame_h))
    point2 = (int(LITTER_BOX_ROI[2] * frame_w), int(LITTER_BOX_ROI[3] * frame_h))

    cv2.rectangle(frame, point1, point2, (0, 160, 255), 2)


class OccupancyDetector:
    """
    「有東西進來就算」用的佔據偵測。

    不看物種、也不需要辨識整隻貓，只比較目前畫面（ROI 內）和空白背景的差異：
    差異比例超過門檻 → 判定有東西佔據貓砂盆。

    有東西時停止更新背景，所以貓坐著不動也不會慢慢被背景吸收、
    導致 15 秒後被誤判成離開。
    開關燈／紅外切換、或重新連線時呼叫 reset() 重新學背景。
    """

    SMALL_W = 160
    SMALL_H = 90

    def __init__(self, roi):
        self.roi = roi
        self.bg = None
        self.started_at = None
        self.present = False
        self.present_since = None
        self.ratio = 0.0

    def reset(self):
        self.bg = None
        self.started_at = None
        self.present = False
        self.present_since = None
        self.ratio = 0.0

    def _roi_mask(self):
        mask = np.zeros((self.SMALL_H, self.SMALL_W), np.uint8)
        if self.roi is None:
            mask[:] = 255
            return mask

        x1 = max(0, min(self.SMALL_W, int(self.roi[0] * self.SMALL_W)))
        y1 = max(0, min(self.SMALL_H, int(self.roi[1] * self.SMALL_H)))
        x2 = max(0, min(self.SMALL_W, int(self.roi[2] * self.SMALL_W)))
        y2 = max(0, min(self.SMALL_H, int(self.roi[3] * self.SMALL_H)))
        mask[y1:y2, x1:x2] = 255
        return mask

    def update(self, frame, now, hold=False):
        """
        回傳 ROI 內「和背景不同」的比例（0~1）。
        hold=True 時（例如 YOLO 已經看到貓）也不更新背景，避免背景把貓吸走。
        """
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        small = cv2.resize(
            gray, (self.SMALL_W, self.SMALL_H), interpolation=cv2.INTER_AREA
        )
        small = cv2.GaussianBlur(small, (5, 5), 0)
        small_f = small.astype(np.float32)

        mask = self._roi_mask()
        roi_area = cv2.countNonZero(mask)
        if roi_area == 0:
            return 0.0

        # 第一次（或 reset 後）先學背景
        if self.bg is None:
            self.bg = small_f
            self.started_at = now
            self.ratio = 0.0
            return 0.0

        # 暖機期間快速學背景，避免一啟動就被殘影觸發
        if now - self.started_at < OCCUPANCY_WARMUP_SECONDS:
            self.bg = self.bg * 0.8 + small_f * 0.2
            self.ratio = 0.0
            return 0.0

        diff = np.abs(small_f - self.bg)
        fg = (diff > OCCUPANCY_PIXEL_DELTA).astype(np.uint8) * 255
        fg = cv2.bitwise_and(fg, mask)
        fg = cv2.medianBlur(fg, 5)
        fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        fg = cv2.dilate(fg, np.ones((5, 5), np.uint8), iterations=1)

        self.ratio = cv2.countNonZero(fg) / float(roi_area)

        if self.present or hold:
            # 已經有東西：只用來判斷東西走了沒，不動背景
            if not self.present and self.ratio >= OCCUPANCY_ENTER_RATIO:
                self.present = True
                self.present_since = now
            elif self.present and self.ratio <= OCCUPANCY_EXIT_RATIO:
                self.present = False
                self.present_since = None
        else:
            if self.ratio >= OCCUPANCY_ENTER_RATIO:
                self.present = True
                self.present_since = now
            else:
                # 沒東西時才慢慢更新背景，吸收光線變化與雜訊
                self.bg = (
                    self.bg * (1.0 - OCCUPANCY_BG_ALPHA)
                    + small_f * OCCUPANCY_BG_ALPHA
                )

        # 佔據太久（例如啟動時貓就在裡面，貓被當成背景）就重建背景
        if (
            self.present
            and self.present_since is not None
            and now - self.present_since > OCCUPANCY_MAX_PRESENT_SECONDS
        ):
            print("↩️ 佔據偵測持續過久，重新學習一次背景")
            self.reset()
            return 0.0

        return self.ratio


class LitterBoxTracker:
    """
    貓砂盆進出的判斷狀態。

    進入的條件（三個都要成立，缺一個就不建立紀錄）：
      1. 貓的框通過位置與大小檢查（見 find_cat_box）
      2. 連續停留夠久（MIN_DWELL_SECONDS）
      3. 不在開關燈的暫停期間

    離開要連續 ABSENCE_COOLDOWN 秒都沒看到貓才算，
    中途被遮擋或單幀漏偵測不會把一次如廁拆成好幾筆。
    """

    def __init__(self):
        self.in_box = False            # 已送過 /enter，目前算在貓砂盆裡
        self.streak_started_at = None  # 本輪連續看到貓的開始時間
        self.visit_started_at = None   # 這一輪如廁的開始時間（截圖檔名用）
        self.last_seen_at = 0.0
        self.last_brightness = None
        self.hold_until = 0.0          # 開關燈後，這個時間點之前不建立新紀錄
        self.light_flash = False

        # 被停留時間擋掉的短暫停（只給除錯樣品用）
        self.rejected_started_at = None
        self.rejected_seconds = 0.0
        self.last_debug_snapshot_at = 0.0

    def debug_snapshot_allowed(self, now):
        """除錯樣品每 DEBUG_SNAPSHOT_INTERVAL_SECONDS 秒最多存一張。"""
        if not DEBUG_SNAPSHOTS or not SNAPSHOT_ENABLED:
            return False

        if now - self.last_debug_snapshot_at < DEBUG_SNAPSHOT_INTERVAL_SECONDS:
            return False

        self.last_debug_snapshot_at = now
        return True

    def update_brightness(self, frame, now):
        """檢查這一格是不是開關燈／紅外切換。"""
        brightness = frame_brightness(frame)

        self.light_flash = (
            self.last_brightness is not None
            and abs(brightness - self.last_brightness) >= LIGHT_CHANGE_DELTA
        )

        if self.light_flash:
            self.hold_until = now + LIGHT_CHANGE_HOLD_SECONDS

        self.last_brightness = brightness

    def update(self, present, now):
        """
        回傳本輪要做的事：
          "enter"     建立一筆如廁紀錄（enteredAt 用 streak_started_at）
          "leave"     結束目前這筆
          "rejected"  有看到東西但停留太短被擋掉（只存除錯樣品）
          None        不動作

        present：這一幀算不算「貓砂盆裡有東西」。
                 來源可能是 YOLO 的貓框，也可能是佔據偵測（motion）。
        """
        self.rejected_started_at = None
        self.rejected_seconds = 0.0

        if present:
            if self.streak_started_at is None:
                self.streak_started_at = now

            self.last_seen_at = now

            if not self.in_box and now >= self.hold_until:
                if now - self.streak_started_at >= MIN_DWELL_SECONDS:
                    self.in_box = True
                    self.visit_started_at = self.streak_started_at
                    return "enter"

            return None

        # 這一幀沒有貓：允許短暫漏偵測，超過容忍時間才算中斷停留
        if (
            self.streak_started_at is not None
            and now - self.last_seen_at > DETECTION_GAP_SECONDS
        ):
            stayed = self.last_seen_at - self.streak_started_at

            # 沒到達停留門檻就走了：人走過去、貓只是路過多數是這種
            if not self.in_box and stayed >= REJECTED_SNAPSHOT_MIN_SECONDS:
                self.rejected_started_at = self.streak_started_at
                self.rejected_seconds = stayed

            self.streak_started_at = None

        if self.in_box and now - self.last_seen_at > ABSENCE_COOLDOWN:
            self.in_box = False
            return "leave"

        if self.rejected_started_at is not None:
            return "rejected"

        return None

    def staying_seconds(self, now):
        """目前這一輪已經連續看到貓幾秒（給畫面顯示用）。"""
        if self.streak_started_at is None:
            return 0.0

        return max(0.0, now - self.streak_started_at)

    def reset(self):
        self.in_box = False
        self.streak_started_at = None
        self.visit_started_at = None
        self.last_seen_at = 0.0
        self.rejected_started_at = None
        self.rejected_seconds = 0.0


# ==========================================
# 2-2. 網頁即時監控 API
#
# 這個程式原本只有本機的 OpenCV 視窗，網頁看不到。
# 這裡多開一個跟 main.py 一樣的 MJPEG 服務（預設 8001），
# 前端「即時監控」切到 Camera 2 時就是連這個 port。
# ==========================================

frame_lock = threading.Lock()
latest_jpeg = None
latest_frame_at = 0.0

live_status_lock = threading.Lock()
live_status = {
    "detected": False,
    "catInBox": False,
    "stayingSeconds": 0.0,
    "confidence": 0.0,
    "motionRatio": 0.0,
    "lastSeenTimestamp": None,
    "cameraConnected": False,
    "cameraError": "",
}

app = FastAPI(title="PawCare Camera 2")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def generate_frames():
    while True:
        with frame_lock:
            frame = latest_jpeg

        if frame is not None:
            yield (
                b"--frame\r\n"
                b"Content-Type: image/jpeg\r\n\r\n"
                + frame
                + b"\r\n"
            )

        # 跟 main.py 一樣約 10 FPS，夠順又不會吃太多 CPU
        time.sleep(0.1)


@app.get("/video_feed")
def video_feed():
    return StreamingResponse(
        generate_frames(),
        media_type="multipart/x-mixed-replace; boundary=frame",
    )


@app.get("/status")
def get_status():
    now = time.time()

    with live_status_lock:
        snapshot = dict(live_status)

    with frame_lock:
        frame_at = latest_frame_at

    with stats_lock:
        stats = dict(today_stats)

    # 超過 10 秒沒有新畫面就當作斷線（避免狀態卡在「已連線」）
    connected = snapshot["cameraConnected"] and (now - frame_at) < 10

    last_seen_ts = snapshot.get("lastSeenTimestamp")
    last_seen = (
        datetime.fromtimestamp(last_seen_ts).astimezone().isoformat()
        if last_seen_ts
        else None
    )

    # 有偵測到貓時不算「離開」，避免畫面明明有貓卻顯示已離開很久
    if snapshot["detected"] or not last_seen_ts:
        missing_seconds = 0
    else:
        missing_seconds = int(max(0, now - last_seen_ts))

    staying = snapshot["stayingSeconds"]

    if snapshot["catInBox"]:
        behavior = "在貓砂盆內"
        mood = "如廁中"
    elif staying > 0:
        behavior = f"停留確認中 {staying:.0f}/{MIN_DWELL_SECONDS:.0f} 秒"
        mood = "觀察"
    else:
        behavior = "不在貓砂盆範圍"
        mood = "未偵測"

    return {
        "cameraId": CAMERA_ID,
        "cameraName": CAMERA_NAME,
        "detectMode": DETECT_MODE,
        "detected": snapshot["detected"],
        "detectedType": "cat",
        "behavior": behavior,
        "mood": mood,
        "confidence": round(snapshot["confidence"] * 100),
        "aspectRatio": 0.0,
        "movement": 0,
        "lastSeenAt": last_seen,
        "missingSince": last_seen if not snapshot["detected"] else None,
        "missingSeconds": missing_seconds,
        "missingMinutes": missing_seconds // 60,
        "cameraConnected": connected,
        "cameraError": snapshot["cameraError"],
        "isLitterBoxCamera": True,
        "litterBox": {
            "inBox": snapshot["catInBox"],
            "stayingSeconds": round(staying, 1),
            "motionRatio": round(snapshot.get("motionRatio", 0.0) * 100, 1),
            "minDwellSeconds": MIN_DWELL_SECONDS,
            "catCount": stats["catCount"],
            "urine24h": stats["urine24h"],
            "poop24h": stats["poop24h"],
            "level": stats["level"],
        },
    }


@app.get("/camera-status")
def get_camera_status():
    with live_status_lock:
        return {
            "connected": live_status["cameraConnected"],
            "error": live_status["cameraError"],
        }


class _QuietUvicornServer(uvicorn.Server):
    # 這個 server 跑在背景執行緒，不能安裝 signal handler。
    # 新版 uvicorn 會自動跳過；這裡覆寫一次，舊版也不會出錯。
    def capture_signals(self):
        return contextlib.nullcontext()

    def install_signal_handlers(self):
        pass


def start_api_server():
    config = uvicorn.Config(
        app,
        host=CAMERA_API_HOST,
        port=CAMERA_API_PORT,
        log_level="warning",
    )
    _QuietUvicornServer(config).run()


# ==========================================
# 3. 載入 YOLO 模型與初始化今日計數
# ==========================================
current_date = time.strftime("%Y-%m-%d")

tracker = LitterBoxTracker()
occupancy = OccupancyDetector(LITTER_BOX_ROI)

# 最後一張有貓的畫面（停留太短被擋掉時，存的樣品要用這一張）
last_cat_frame = None

print("目前的如廁偵測條件：")
print(f"  偵測模式：{DETECT_MODE}（yolo=只認貓 / motion=有東西就算 / any=兩者任一）")
print(f"  佔據門檻：ROI 內 ≥ {OCCUPANCY_ENTER_RATIO * 100:.0f}% 和背景不同才算有東西")
print(f"  信心度 ≥ {CONF_THRESHOLD}")
print(f"  貓砂盆範圍：{LITTER_BOX_ROI if LITTER_BOX_ROI else '未設定（整個畫面）'}"
      f"｜重疊 ≥ {ROI_OVERLAP_MIN * 100:.0f}%")
print(f"  連續停留 ≥ {MIN_DWELL_SECONDS:.0f} 秒才記錄進入")
print(f"  離開超過 {ABSENCE_COOLDOWN:.0f} 秒才算結束（中途漏偵測容忍 {DETECTION_GAP_SECONDS:.0f} 秒）")

if SNAPSHOT_ENABLED:
    print(f"  進入／離開各存一張截圖當樣品：{SNAPSHOT_DIR}")

    if DEBUG_SNAPSHOTS:
        print(
            f"  被擋掉的偵測也會存到 {SNAPSHOT_DIR / CAMERA_ID / '_rejected'}"
            f"（每 {DEBUG_SNAPSHOT_INTERVAL_SECONDS:.0f} 秒最多一張）"
        )
    else:
        print("  被擋掉的偵測：不存樣品（PET_DEBUG_SNAPSHOTS=0）")
else:
    print("  截圖樣品：已關閉（PET_SNAPSHOTS=0）")

if LITTER_BOX_ROI is None:
    print("ℹ️ 未設定貓砂盆範圍，以整個畫面判斷（攝影機離貓砂盆很近時通常沒問題）。")

# 啟動時先跟後端拿今天的次數與停留時間（資料庫統計，重啟不會歸零）
refresh_stats()
threading.Thread(target=stats_loop, daemon=True).start()

# 網頁即時監控用的影像服務（http://localhost:8001/video_feed）
threading.Thread(target=start_api_server, daemon=True).start()
print(f"📺 網頁監控服務：http://localhost:{CAMERA_API_PORT}/video_feed")

# ==========================================
# 4. 連線攝影機（畫面改由網頁監控顯示，不開本機視窗）
#
# ROI 設定方式（不用本機視窗也能設）：
#   1. 環境變數 LITTER_BOX_ROI="0.30,0.45,0.85,1.00"
#   2. 直接編輯 litter_box_roi.json（格式 [x1, y1, x2, y2]，0~1）
# ==========================================
cap = cv2.VideoCapture(CAMERA_SOURCE, cv2.CAP_FFMPEG)
# 減少緩衝區延遲，讓畫面更即時
cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)

print(
    f"正在連線至 Tapo C210 串流...（日期：{current_date}｜"
    f"今日累計：{today_stats['catCount']} 次）"
)
print("💡 畫面請到網頁「即時監控 → Camera 2」觀看（本機不開視窗）")

# 最近一次看到貓的時間（給網頁狀態用）
last_seen_timestamp = None

while True:
    # 限制處理幀率（記錄開始時間，迴圈末尾補足間隔）
    loop_started_at = time.time()

    # 檢查是否跨日（過午夜 00:00 顯示自動歸零；資料庫以日期分開統計）
    today = time.strftime("%Y-%m-%d")
    if today != current_date:
        current_date = today
        tracker.reset()
        print(f"新的一天 ({current_date})，今日統計重新開始！")

    ret, frame = cap.read()

    # 若跨網路連線暫時中斷，自動嘗試重新連線
    if not ret or frame is None:
        print("暫時無法取得畫面，2 秒後嘗試重新連線...")

        with live_status_lock:
            live_status["cameraConnected"] = False
            live_status["cameraError"] = "無法取得攝影機畫面，正在重新連線"

        cap.release()
        occupancy.reset()  # 重新連線後畫面可能不同，重學背景
        time.sleep(2)
        cap = cv2.VideoCapture(CAMERA_SOURCE, cv2.CAP_FFMPEG)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        continue

    with live_status_lock:
        live_status["cameraConnected"] = True
        live_status["cameraError"] = ""

    frame_h, frame_w = frame.shape[:2]
    current_time = time.time()

    # 先判斷這格是不是開關燈／紅外切換
    tracker.update_brightness(frame, current_time)

    if tracker.light_flash:
        print(
            "💡 畫面亮度瞬間變化過大（可能是開關燈），"
            f"暫停建立新的如廁紀錄 {LIGHT_CHANGE_HOLD_SECONDS:.0f} 秒"
        )
        # 開關燈/紅外切換會讓整張畫面變掉，重新學一次背景
        occupancy.reset()

    if DETECT_MODE == "motion":
        # motion 模式不需要 YOLO：省 CPU，也避免模型在夜視畫面亂框
        cat_box, cat_confidence, reject_reason = None, 0.0, None
    else:
        # 進行 YOLO 影像辨識（只偵測 cats 與 dogs）
        results = model.predict(
            source=frame,
            classes=PET_CLASSES,
            conf=CONF_THRESHOLD,
            imgsz=YOLO_IMGSZ,
            device=YOLO_DEVICE,
            iou=0.5,  # NMS：抑制同一隻貓的重疊框
            verbose=False
        )

        # 只留位置、大小都合理的貓框（人走過去、陰影通常在這裡就被擋掉）
        cat_box, cat_confidence, reject_reason = find_cat_box(
            results, frame_w, frame_h
        )

    cat_present = cat_box is not None

    # 佔據偵測：不看物種，只看貓砂盆範圍裡有沒有東西和背景不同
    motion_ratio = occupancy.update(frame, current_time, hold=cat_present)
    motion_present = occupancy.present

    if DETECT_MODE == "yolo":
        present = cat_present
    elif DETECT_MODE == "motion":
        present = motion_present
    else:  # any
        present = cat_present or motion_present

    if cat_present:
        present_confidence = cat_confidence
    elif motion_present:
        present_confidence = motion_ratio
    else:
        present_confidence = max(cat_confidence, motion_ratio)

    # 畫面不畫任何框（YOLO 仍在背景偵測，只是不疊框在影像上）
    annotated_frame = frame.copy()

    # 記著最後一張有東西的畫面，停留太短被擋掉時要存的是這一張
    if present or reject_reason is not None:
        last_cat_frame = annotated_frame.copy()
        last_seen_timestamp = current_time

    event = tracker.update(present, current_time)

    if event == "enter":
        stayed = current_time - tracker.streak_started_at
        print(
            f"[{current_date}] 貓砂盆內有東西連續停留 {stayed:.0f} 秒，"
            f"記錄為進入貓砂盆（信心度 {present_confidence:.2f}）"
        )
        post_enter(iso_at(tracker.streak_started_at))

        path = save_snapshot(annotated_frame, tracker.visit_started_at, "enter")
        log_snapshot(tracker.visit_started_at, current_time, "enter", path)

        if path:
            print(f"📸 已存進入時的截圖：{path}")

    elif event == "leave":
        print(
            f"貓咪已離開貓砂盆範圍（超過 {ABSENCE_COOLDOWN:.0f} 秒沒看到）"
        )
        post_leave()

        started = tracker.visit_started_at or tracker.last_seen_at
        path = save_snapshot(annotated_frame, started, "leave")
        log_snapshot(started, current_time, "leave", path)

        if path:
            print(f"📸 已存離開時的截圖：{path}")

    elif event == "rejected":
        # 有看到貓但沒停留夠久：存到 _rejected 當樣品，不進資料庫
        if tracker.debug_snapshot_allowed(current_time):
            started = tracker.rejected_started_at
            stage = f"dwell{int(tracker.rejected_seconds)}s"

            path = save_snapshot(
                last_cat_frame or annotated_frame,
                started,
                stage,
                folder_suffix="_rejected",
            )
            log_snapshot(started, current_time, f"rejected:{stage}", path)

            print(
                f"🚫 只停留 {tracker.rejected_seconds:.0f} 秒（不到 "
                f"{MIN_DWELL_SECONDS:.0f} 秒），不記錄；樣品：{path}"
            )

    elif (
        not present
        and reject_reason is not None
        and tracker.debug_snapshot_allowed(current_time)
    ):
        # YOLO 有框但被位置／大小擋掉（佔據偵測也沒看到東西時才存樣品）
        path = save_snapshot(
            annotated_frame,
            current_time,
            reject_reason,
            folder_suffix="_rejected",
        )
        log_snapshot(current_time, current_time, f"blocked:{reject_reason}", path)

        print(f"🚫 擋掉一個 {reject_reason} 的框（信心度 {cat_confidence:.2f}）；樣品：{path}")

    # 在畫面左上角顯示今日次數（尿尿／大便分開）與目前的評估
    with stats_lock:
        count = today_stats["catCount"]
        urine = today_stats["urine24h"]
        poop = today_stats["poop24h"]
        level = today_stats["level"]

    staying = tracker.staying_seconds(current_time)

    # 更新給網頁用的即時狀態
    with live_status_lock:
        live_status.update({
            "detected": present or reject_reason is not None,
            "catInBox": tracker.in_box,
            "stayingSeconds": staying,
            "confidence": float(present_confidence),
            "motionRatio": float(motion_ratio),
            "lastSeenTimestamp": last_seen_timestamp,
            "cameraConnected": True,
            "cameraError": "",
        })

    if tracker.in_box:
        state_text = "In Litter Box"
    elif tracker.streak_started_at is not None:
        state_text = f"Confirming {staying:.0f}/{MIN_DWELL_SECONDS:.0f}s"
    else:
        state_text = "Away"

    status_text = (
        f"[{current_date}] Count: {count} | "
        f"Pee: {urine} | Poop: {poop} | "
        f"{state_text}"
    )

    # 不在畫面上疊任何文字或框，狀態全部交給網頁顯示。
    # status_text / level 仍計算，只是不畫出来（終端機仍會印事件）。

    # 串流畫面縮小再編碼，減輕 CPU
    stream_frame = annotated_frame
    if STREAM_WIDTH > 0 and stream_frame.shape[1] > STREAM_WIDTH:
        ratio = STREAM_WIDTH / stream_frame.shape[1]
        stream_frame = cv2.resize(
            stream_frame,
            (STREAM_WIDTH, int(stream_frame.shape[0] * ratio)),
            interpolation=cv2.INTER_AREA,
        )

    # 壓成 JPEG 給網頁的 MJPEG 串流用
    encoded, buffer = cv2.imencode(
        ".jpg",
        stream_frame,
        [int(cv2.IMWRITE_JPEG_QUALITY), STREAM_QUALITY],
    )
    if encoded:
        with frame_lock:
            latest_jpeg = buffer.tobytes()
            latest_frame_at = current_time

    # 補足到目標幀率，避免無節制地解碼／推論／編碼
    if FRAME_INTERVAL > 0:
        elapsed = time.time() - loop_started_at
        if elapsed < FRAME_INTERVAL:
            time.sleep(FRAME_INTERVAL - elapsed)

    # 不再開本機視窗，畫面由網頁 MJPEG 串流顯示

cap.release()
print("結束監控程式")
