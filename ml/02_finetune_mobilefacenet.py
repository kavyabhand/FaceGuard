"""
02_finetune_mobilefacenet.py
----------------------------
Fine-tunes a MobileFaceNet backbone with ArcFace loss on CASIA-WebFace or
MS-Celeb-1M, with augmentation tuned for Indian demographics and harsh
outdoor lighting typical of NHAI construction sites.

Architecture:  MobileFaceNet (Ji et al., 2018) with global depthwise conv
Loss:          ArcFace (Deng et al., 2018)  s=64, m=0.5
Optimizer:     Adam lr=1e-4, cosine annealing LR schedule
Clipping:      max_norm=5.0

Data directory layout expected:
    data/
    └── faces/
        ├── identity_0001/
        │   ├── img_001.jpg
        │   └── img_002.jpg
        └── identity_0002/
            └── ...

Run:
    python ml/02_finetune_mobilefacenet.py --data data/faces --epochs 30

Saves best checkpoint to ml/weights/mobilefacenet_arcface_indian.pth
"""

import argparse
import math
import os
import sys
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader
from torchvision import datasets, transforms

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
WEIGHTS_DIR = Path(__file__).parent / "weights"
BEST_CKPT = WEIGHTS_DIR / "mobilefacenet_arcface_indian.pth"

# ---------------------------------------------------------------------------
# MobileFaceNet Architecture
# ---------------------------------------------------------------------------


class DepthwiseSeparableConv(nn.Module):
    """Depthwise separable convolution block: DW conv → BN → ReLU → PW conv → BN."""

    def __init__(self, in_ch: int, out_ch: int, stride: int = 1) -> None:
        super().__init__()
        self.dw = nn.Conv2d(in_ch, in_ch, 3, stride=stride, padding=1, groups=in_ch, bias=False)
        self.bn_dw = nn.BatchNorm2d(in_ch)
        self.pw = nn.Conv2d(in_ch, out_ch, 1, bias=False)
        self.bn_pw = nn.BatchNorm2d(out_ch)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = F.relu(self.bn_dw(self.dw(x)), inplace=True)
        return F.relu(self.bn_pw(self.pw(x)), inplace=True)


class Bottleneck(nn.Module):
    """Linear bottleneck (MobileNetV2-style) with optional residual."""

    def __init__(self, in_ch: int, out_ch: int, stride: int, expand: int) -> None:
        super().__init__()
        mid = in_ch * expand
        self.use_res = stride == 1 and in_ch == out_ch
        layers: list[nn.Module] = []
        if expand != 1:
            layers += [nn.Conv2d(in_ch, mid, 1, bias=False), nn.BatchNorm2d(mid), nn.ReLU6(inplace=True)]
        layers += [
            nn.Conv2d(mid, mid, 3, stride=stride, padding=1, groups=mid, bias=False),
            nn.BatchNorm2d(mid),
            nn.ReLU6(inplace=True),
            nn.Conv2d(mid, out_ch, 1, bias=False),
            nn.BatchNorm2d(out_ch),
        ]
        self.conv = nn.Sequential(*layers)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return x + self.conv(x) if self.use_res else self.conv(x)


class MobileFaceNet(nn.Module):
    """
    MobileFaceNet as described in 'MobileFaceNets: Efficient CNNs for Accurate
    Real-Time Face Verification on Mobile Devices' (Ji et al., 2018).

    Key modification over standard MobileNetV2:
      - Global depthwise convolution replaces global average pooling before
        the embedding layer, preserving spatial structure of face features.
      - Output: L2-normalised embedding.
    """

    def __init__(self, embedding_dim: int = 192) -> None:
        super().__init__()
        self.embedding_dim = embedding_dim

        # Input stem: 3×112×112 → 64×56×56
        self.stem = nn.Sequential(
            nn.Conv2d(3, 64, 3, stride=2, padding=1, bias=False),
            nn.BatchNorm2d(64),
            nn.ReLU6(inplace=True),
        )

        # Depthwise separable conv: 64×56×56 → 64×56×56 (no downsample)
        self.dw_sep = DepthwiseSeparableConv(64, 64, stride=1)

        # Bottleneck stack (t=expand, c=out_ch, n=repeat, s=stride)
        self.bottlenecks = nn.Sequential(
            *self._make_layer(64, 64,  stride=2, expand=2, repeat=5),   # → 64×28×28
            *self._make_layer(64, 128, stride=2, expand=4, repeat=1),   # → 128×14×14
            *self._make_layer(128, 128, stride=1, expand=2, repeat=6),  # → 128×14×14
            *self._make_layer(128, 128, stride=2, expand=4, repeat=1),  # → 128×7×7
            *self._make_layer(128, 128, stride=1, expand=2, repeat=2),  # → 128×7×7
        )

        # Pointwise conv before global depthwise: 128×7×7 → 512×7×7
        self.pw_conv = nn.Sequential(
            nn.Conv2d(128, 512, 1, bias=False),
            nn.BatchNorm2d(512),
            nn.ReLU6(inplace=True),
        )

        # Global depthwise conv: 512×7×7 → 512×1×1
        self.global_dw = nn.Sequential(
            nn.Conv2d(512, 512, kernel_size=7, groups=512, bias=False),
            nn.BatchNorm2d(512),
        )

        # Embedding projection: 512 → embedding_dim (no bias, no activation)
        self.embedding = nn.Sequential(
            nn.Flatten(),
            nn.Linear(512, embedding_dim, bias=False),
            nn.BatchNorm1d(embedding_dim),
        )

        self._init_weights()

    @staticmethod
    def _make_layer(in_ch: int, out_ch: int, stride: int, expand: int, repeat: int) -> list[nn.Module]:
        layers = [Bottleneck(in_ch, out_ch, stride, expand)]
        for _ in range(1, repeat):
            layers.append(Bottleneck(out_ch, out_ch, 1, expand))
        return layers

    def _init_weights(self) -> None:
        for m in self.modules():
            if isinstance(m, nn.Conv2d):
                nn.init.kaiming_normal_(m.weight, mode="fan_out", nonlinearity="relu")
            elif isinstance(m, nn.BatchNorm2d):
                nn.init.ones_(m.weight)
                nn.init.zeros_(m.bias)
            elif isinstance(m, nn.Linear):
                nn.init.normal_(m.weight, 0, 0.01)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.stem(x)
        x = self.dw_sep(x)
        x = self.bottlenecks(x)
        x = self.pw_conv(x)
        x = self.global_dw(x)
        x = self.embedding(x)
        return F.normalize(x, p=2, dim=1)  # L2-normalise


# ---------------------------------------------------------------------------
# ArcFace Loss
# ---------------------------------------------------------------------------


class ArcFaceLoss(nn.Module):
    """
    ArcFace (Additive Angular Margin Loss) as in Deng et al., 2019.
    margin m=0.5, scale s=64.
    """

    def __init__(self, embedding_dim: int, num_classes: int, s: float = 64.0, m: float = 0.5) -> None:
        super().__init__()
        self.s = s
        self.m = m
        self.weight = nn.Parameter(torch.FloatTensor(num_classes, embedding_dim))
        nn.init.xavier_uniform_(self.weight)

        self.cos_m = math.cos(m)
        self.sin_m = math.sin(m)
        self.th = math.cos(math.pi - m)
        self.mm = math.sin(math.pi - m) * m

    def forward(self, features: torch.Tensor, labels: torch.Tensor) -> torch.Tensor:
        # Normalise weight vectors
        w = F.normalize(self.weight, p=2, dim=1)
        # Cosine similarity
        cosine = F.linear(features, w)           # (B, C)
        sine = torch.sqrt(1.0 - cosine.pow(2).clamp(0, 1))

        # cos(theta + m) = cos*cos_m - sin*sin_m
        phi = cosine * self.cos_m - sine * self.sin_m

        # Numerical stability: if cos(theta) < cos(pi - m), use approximation
        phi = torch.where(cosine > self.th, phi, cosine - self.mm)

        # One-hot to select target logit
        one_hot = torch.zeros_like(cosine)
        one_hot.scatter_(1, labels.unsqueeze(1), 1.0)

        logits = (one_hot * phi) + ((1.0 - one_hot) * cosine)
        logits *= self.s

        return F.cross_entropy(logits, labels)


# ---------------------------------------------------------------------------
# Data Augmentation
# ---------------------------------------------------------------------------


def build_transform(train: bool) -> transforms.Compose:
    """
    Augmentation tuned for NHAI field conditions:
      - Colour jitter covers harsh outdoor lighting (bright sun, shadows)
      - Gaussian blur simulates motion blur from handheld devices
      - Random rotation handles tilted faces at checkpoint booths
    """
    if train:
        return transforms.Compose([
            transforms.Resize((112, 112)),
            transforms.RandomHorizontalFlip(p=0.5),
            transforms.RandomRotation(degrees=10),
            transforms.ColorJitter(
                brightness=(0.5, 1.5),
                contrast=(0.5, 1.5),
                saturation=(0.5, 1.5),
                hue=0.1,
            ),
            transforms.RandomApply([transforms.GaussianBlur(kernel_size=5, sigma=(0.1, 2.0))], p=0.1),
            transforms.ToTensor(),
            transforms.Normalize(mean=[0.5, 0.5, 0.5], std=[0.5, 0.5, 0.5]),
        ])
    else:
        return transforms.Compose([
            transforms.Resize((112, 112)),
            transforms.ToTensor(),
            transforms.Normalize(mean=[0.5, 0.5, 0.5], std=[0.5, 0.5, 0.5]),
        ])


# ---------------------------------------------------------------------------
# Training
# ---------------------------------------------------------------------------


def train_one_epoch(
    model: MobileFaceNet,
    criterion: ArcFaceLoss,
    loader: DataLoader,
    optimizer: torch.optim.Optimizer,
    device: torch.device,
    epoch: int,
) -> float:
    model.train()
    criterion.train()
    total_loss = 0.0

    for step, (images, labels) in enumerate(loader):
        images = images.to(device, non_blocking=True)
        labels = labels.to(device, non_blocking=True)

        embeddings = model(images)
        loss = criterion(embeddings, labels)

        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(
            list(model.parameters()) + list(criterion.parameters()),
            max_norm=5.0,
        )
        optimizer.step()

        total_loss += loss.item()

        if step % 50 == 0:
            print(f"  Epoch {epoch:3d} | step {step:5d}/{len(loader)} | loss {loss.item():.4f}")

    return total_loss / len(loader)


def save_checkpoint(
    path: Path,
    model: MobileFaceNet,
    criterion: ArcFaceLoss,
    optimizer: torch.optim.Optimizer,
    epoch: int,
    loss: float,
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(
        {
            "epoch": epoch,
            "loss": loss,
            "model_state_dict": model.state_dict(),
            "arcface_state_dict": criterion.state_dict(),
            "optimizer_state_dict": optimizer.state_dict(),
            "embedding_dim": model.embedding_dim,
        },
        path,
    )
    print(f"  Saved checkpoint → {path}  (loss={loss:.4f})")


def main() -> None:
    parser = argparse.ArgumentParser(description="Fine-tune MobileFaceNet with ArcFace")
    parser.add_argument("--data", type=str, default="data/faces",
                        help="Root directory of face dataset (ImageFolder layout)")
    parser.add_argument("--epochs", type=int, default=30)
    parser.add_argument("--batch_size", type=int, default=128)
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--embedding_dim", type=int, default=192)
    parser.add_argument("--num_workers", type=int, default=4)
    parser.add_argument("--resume", type=str, default=None,
                        help="Path to checkpoint to resume from")
    args = parser.parse_args()

    data_root = Path(args.data)
    if not data_root.exists():
        print(
            f"\n[ERROR] Data directory not found: {data_root.resolve()}\n\n"
            "Please provide a face dataset in ImageFolder format:\n"
            "  data/\n"
            "  └── faces/\n"
            "      ├── person_0001/\n"
            "      │   ├── img1.jpg\n"
            "      │   └── img2.jpg\n"
            "      └── person_0002/\n"
            "          └── ...\n\n"
            "Recommended datasets (both require an academic agreement):\n"
            "  CASIA-WebFace : https://github.com/happynear/AMSoftmax/tree/master/data\n"
            "  MS-Celeb-1M   : https://academictorrents.com/details/"
            "9e67eb7cc23c9417f39778a8e06cca5e26196a97\n\n"
            "For Indian demographics supplementation:\n"
            "  JFAD          : http://jfad.tuit.uz\n"
            "  HIF dataset   : search 'HIF Heterogeneous Indian Face Dataset'\n",
            file=sys.stderr,
        )
        sys.exit(1)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Device: {device}")

    # Dataset
    train_dataset = datasets.ImageFolder(root=str(data_root), transform=build_transform(train=True))
    num_classes = len(train_dataset.classes)
    print(f"Classes (identities): {num_classes}")
    print(f"Total images        : {len(train_dataset)}")

    train_loader = DataLoader(
        train_dataset,
        batch_size=args.batch_size,
        shuffle=True,
        num_workers=args.num_workers,
        pin_memory=True,
        drop_last=True,
    )

    # Model + loss
    model = MobileFaceNet(embedding_dim=args.embedding_dim).to(device)
    criterion = ArcFaceLoss(args.embedding_dim, num_classes).to(device)

    # Optimizer
    params = list(model.parameters()) + list(criterion.parameters())
    optimizer = torch.optim.Adam(params, lr=args.lr, weight_decay=5e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.epochs, eta_min=1e-6)

    start_epoch = 1
    best_loss = float("inf")

    # Resume
    if args.resume:
        ckpt = torch.load(args.resume, map_location=device)
        model.load_state_dict(ckpt["model_state_dict"])
        criterion.load_state_dict(ckpt["arcface_state_dict"])
        optimizer.load_state_dict(ckpt["optimizer_state_dict"])
        start_epoch = ckpt["epoch"] + 1
        best_loss = ckpt["loss"]
        print(f"Resumed from {args.resume} (epoch {ckpt['epoch']})")

    print(f"\nStarting training: {args.epochs} epochs, batch={args.batch_size}, lr={args.lr}")
    print("=" * 60)

    for epoch in range(start_epoch, args.epochs + 1):
        avg_loss = train_one_epoch(model, criterion, train_loader, optimizer, device, epoch)
        scheduler.step()

        print(f"Epoch {epoch:3d}/{args.epochs}  avg_loss={avg_loss:.4f}  lr={scheduler.get_last_lr()[0]:.2e}")

        # Checkpoint every 5 epochs
        if epoch % 5 == 0:
            ckpt_path = WEIGHTS_DIR / f"mobilefacenet_epoch{epoch:03d}.pth"
            save_checkpoint(ckpt_path, model, criterion, optimizer, epoch, avg_loss)

        # Save best
        if avg_loss < best_loss:
            best_loss = avg_loss
            save_checkpoint(BEST_CKPT, model, criterion, optimizer, epoch, avg_loss)
            print(f"  ** New best loss: {best_loss:.4f} **")

    print("\nTraining complete.")
    print(f"Best checkpoint : {BEST_CKPT.resolve()}")
    print(f"Next step       : python ml/03_convert_to_tflite.py")


if __name__ == "__main__":
    main()
