#!/usr/bin/env python3
"""
atm_host_commissioning_v4.py
===========================================================================================
ATM + HOST key commissioning patch  [atm_commissioning_v4]

ONE file that patches BOTH projects:
  --atm-root   Q-CASH ATM 3D  (default E:\\ATM_NDC\\ATM_SIMULATOR)
  --host-root  Baobab Host    (default E:\\HOST_VSCODE\\host-simulator)
Either root may be skipped with --skip-atm / --skip-host.

What it does
  ATM : new Commissioning wizard (TEST = load Host-tagged keys, no ceremony;
        PRODUCTION = zeroize -> custodian components+KCV -> TMK -> Host KCV proof ->
        TPK/TAK under TMK -> Host acceptance), TEST/PRODUCTION manuals, redesigned
        Supervisor header/navigation, and Lab Quick Sync no longer marks fallback keys valid.
  HOST: new router atm_commissioning_router.py (profile + Host checklist, test-keys,
        tmk-verify, key-download, verify, reset). Existing endpoints are not changed.

Usage
  python atm_host_commissioning_v4.py --dry-run
  python atm_host_commissioning_v4.py --apply
  python atm_host_commissioning_v4.py --rollback
"""
import argparse
import base64
import json
import sys
import zlib
from datetime import datetime
from pathlib import Path

MARK = "[atm_commissioning_v4]"
MANIFEST = ".patch_atm_commissioning_v4_manifest.json"
BACKUP_DIR = ".patch_atm_commissioning_v4_backup"
DEFAULT_ATM_ROOT = Path(r"E:\ATM_NDC\ATM_SIMULATOR")
DEFAULT_HOST_ROOT = Path(r"E:\HOST_VSCODE\host-simulator")

PAYLOADS = {
    "engine_block": (
        "eNq1Wt122zYSvs9ToOfklFQrUU7Spq1cx0eRmcR1LHllOT1t1seCJchiRZFckrKtuLrdB9iX2ft9lH2SnRkAJCDRttpmcxGL4ACY"
        "GczPNwMy1myyvc/17wnD5T7yfH4xiufzIMuCOAqiq4vrb87ZwD8dsCY76fcOzjqDw16XWTRyLpNk8l+LvYuznKUiFDwTGcunguX8"
        "6kqM2UwsM+aG/JLFUbissQaLYjYSqZjH0bLOjjofYFrjWqTBJADyKbzRGxgMtNgnkcbBJ8Ear9hokeXxOOAR8pXEkYjy7GtcCN4N"
        "jo/wD7GDQ0kaxxN6cXLUHLSP2CIai9Qi46ORSHIejdTGn1PJSRpc81wwni2jEamxw8PQfYJKm4t8Go9bzHnrDxz2O3NOeqcDp07v"
        "Ep5PWyzLU9C3HLmMx8v9FrA/i+KbSI7FLXbHLkHj+5p2l8GRHo6LZ7Zie+xuBdS1FjtJYzhF8eMdi2ctWDCG04p2gZLni6zFosX8"
        "UqS7bMxz3mI8Wu4ykaZxWq71it3RvqM4Ar3hxrC6G3v06/ff4diDzMPlhDcFzZ6lIY5e+N0PF+9Atouz/vuaB2vN3ZqXiiTkI+E2"
        "/978+mmzzhyntmssDmLItUmetcWLMVq6PTi+ODwoFs7jsyQRaQd4cq0lR3kIS0bihrUv4zTvxFGexmEoUpssD+ZgIHvsJojG8Y2X"
        "iXwAI/Eid90a23uFy3gcF3Brdfb8252dHTU9T5dKP3qpFFxhj/EbHuRsIvLR1B0+vUNlrZo8CZogRiMX6TyIeJg1L5cNHAjGzad3"
        "IhrFY3HWP+xoA3fhXW3VtBwRCNFOVsN6sa+2qnrxPBUcDD5rkQGxL/b2yAMmQQTOtg/m46AeYIPGYJkIB6yRJ0kYjHgOezR/y+LI"
        "ARtqlZPKlXHBe5b96bTX9aTVBJOlizS16kWy4Aqkb5FW5W/1aqW0ylgo8tIm8QQXYajfmTpnRFUoHJTvIf9usdCKgVijqTGh+RVE"
        "o6iB7EpBvmpqWnNzkfMAbcdx9FLBhLm025df0q6eorEUUTNZ02vkoGaISOYkCBXMkdpyQHnmq9a6Ko2XpVzqbyryRRox6d4ofjyr"
        "F96Nz/J3nXaoa+eWhLCv48B2al/wreG7weCEPb0rJ66GbCX31Jp0BR1Kbc3u59kVSCr2vYjPhRSPXM7HHVHEIQXecTAG9YOvR9kN"
        "uNxNAC4egUsxSBjKT2pD4GnY4RHSpYLDnq95fAnZRIbunCnCFvyADeciy/gVBSOxGu5WKWYCziZKvezUlXGhWRVKQQkKWSfooGFp"
        "aCoyjCB8pjo2UNRQJ4LnsXqCyeSrr1gf/I/yIRpaJkbAi+QdMtMkCAVzIVFmlAjhf3ozmorRLAyyvOaxzpRHVxBGQP4pxuA4osUg"
        "5nnSWMvMciIXdCk6HkbJIi/SQJ0t0tAeuj8fKB2WKUVxui+zvNpmPRukheNRoC5SHWU3CO9qEfhZRgGVvVoFd3WZvlqslKEIBOhy"
        "X6RoqnC48ANPbR9TwUVgeFrVURcCDS3FT8DQxRgNJ/Xo2HFhR8yTfKlM0jEs/snG6nm6MBd3rMXBVsceCKuewc2IYTguW4m7pq2c"
        "5iJhzxjEy3zK5pABMjilS7A20inTuYLlMRmBdCLUZYDR2mNHiLV4Kli3NwCiBRjSeMNMXsN6ho1smsj/y0LQXyLI25DWjeP9HJld"
        "IxEtwWfGIkmFbWtnU0LViQfTUpPCVOGX0k9pprROgjHUvWPIXy8KwSWUyRrJjwjD+Mp1/H4f7GnY6R0fH56eAig+7L4FfYMsCJTf"
        "HL732Zs2/H/A3vT6YNSKsxUgbsAJqQ6Nq2FtdxtfKWfYLqBUAhop5VL4B1lFXA8qh5MACtSJ8U7Jq3ZHqY/BxtFzINM4dWMcTqtF"
        "s81BrSLyOzWuwkWi4gDqW5+ITuCLCGDyKRmqm3j4uGYeOFQD5sanOQdU9wLOf8ep6fmXPJp1IY3hJgGIHuQLdLYLSm32QppUT9X+"
        "qqfr56q5Jm3BeixhGM7Vv9d5V8N6yijIl0iOf9dIcUiTzaXeT89O/P6Hw9Ne33liYi55WoAaIQe55hgZ4mH3TW/DEtmzFnvdO+se"
        "oLGp01gx9/1Ztwcja9pe1digpzM32CcZceed3zl6fwi/cAUMzlCaLqJ8RWatrVbbrBKkiMPquQi3SSFqEfwB6EZilANAtVjEh6qD"
        "dcBQjHFnhbWrnZ9ba6wS1NlBKAWZD1j9xyJIYbsgF/MMSrosQ4Q1XBcPX7tZTYq58obyKKzE0M5mZcSfQKbCB8IfdplNJTkeriq2"
        "OaQOXV0vmYC/S6qK0WwA0ajcYBepVKgMRJZjNnFlftYpQrnbRn7Q5H2RLcL8jwGDHOY2kP0qaKC2fAQE4OyHIYDGukaiVx0LpBWI"
        "Q5nioQDMCvVWhT8kBekhXAQ8/LEvRnE6/tEZHB9RHT84UX/bR7De+xgKsDFo59UrqsXlaniIrlIQZFUGJcFHWqAu59fl9HMEDES2"
        "jrFnsJiUn8T/iKuc71ok0kD2dPCb7UvIejEVt6QBx8x8WfOKEl9VllV6D7J34pYyXlpnL57XzPrmAaUPbU3zCNzqmocB+iFyDT74"
        "4jlDpkZTnnLw0DRj4jYhX60NyxN5vrOjD6MsepSoPByBpLPRteSvtq4JDvh8bOkCaLUWLJG9DMpf4UJd8NISX68BFZ/+idUe7ryt"
        "IrS86ILgN3PMh6p1lnHwX0zatPKKXS5ycnI4WwbKWgh2FVwLIoENV49ppTQJtDmmzgxEbhHDdRaMW6YuxBKCoYhybMKlSi224WMh"
        "nAuQqbBnMHGsmayKXLVQbNv0Bv6R9VrMOrZp5n/aNPFkpF3qVddME4ZLFbRYSUXKQIPRQzVLK/lWWnkkHck4QbEZ/HjbOFHih1mB"
        "f7K5xEqKO6VdGL6gcC9509Q3PMX+0Dq1GlbEa2mmSAJJEi6L8J+DQP5tjl65FuTrRhUESL/OQn4pwiI3WCkA7SGKbwBfzRMLTyCs"
        "0wBojueUz5TFHB9Ji7iHOLGITx4m5hZx2yKWDArM3cyNCKhVng8kO5Ddj7DhtPeKFSg2MvCaNjG500d8dS73KuwBbc5+D0P6LQVF"
        "24B0jxhCB+mX8Iq9AIAYCJKKfpHASWNRm1cAOgt+S9O8w054C+V3SWzwAZBaD5zIgXYxgIpgK8M+SRp0sX3DxWjEM2OOGsKQi81E"
        "jBePAM4C+pSQJsPq+HkLwIvqqGDgbBj4p46jEZvya1GiJdndp2dssWyUw+h2hbkbkAZr8So4k89sPGPDpc2qs75R3ppQBhQTz9bK"
        "QrPaI+mP/F/Y+177gPX9N2en/gHCTphIWcUo5zKAk2M56m5X4+lF7JhGTKyHAcQjyMtx78Bn//k3QfbGoP32rX/gbFQIP7f73YJ7"
        "nNEi/qE0NaahWKcAWY+PWGHS5PdgJSvWRDs0X5yUL9rWi7Z8QSPSEodI5CsiZXcrbCQ6EsRDSdLx+/5xr/sLhN32a9brvv9laJX8"
        "15ug9QOB6DYiV5TLub8gucbGq9Z/fJPhCP7dKEmQsAAOwDf1b0LKA2wCdlhaMfYICc3ri7IWu0dxcDb3aA7fVKpOlRzyIk8ycSNS"
        "oTnRUMTu2RZuNUdzvC7bCxXly9o1GyQJEY0Ll0TsezPlchP/5ASK/XCc7ZZ74i0fx7sU7BBDuZSROjY8uTwgVd7SMdHFWnGR6Gzh"
        "4ZQtSp9FVe1uU8/I6zvmyGrLKS9lkJ0iZs5nFxJ50JFJHLyvnjA+opUWxElJfGIRn1QQ85K4bRG3K4iFIrZaEAoV7+NdgBWfVdlF"
        "HUwsvNppypdekNFfDS/QxGsPxDKq8tudjn8yaHc7ultl9F+3bU1tVHHSKVSDRLZ1naqyDTksoSk9ASyTdtOPbz6e201FrBeQyJsE"
        "IRQlrntLF4Bf3HqE3LEScG89Kt+wEgB7Q7zwO7ul5gJosmbFlBgN67XsoWqdQfBfC57yKoZ6LHhiUnc0aCqwCJ9P79C6VjVS4yav"
        "JSvAc6JHAU1IvlcMfykSUL/3WxxEroOhwqlRyJSb9v2f/E71pqCme5ZuD47N5em4Gg5GcFoTX2GONN9tcHBfkDXD60ZYlSpUoSOa"
        "BOk8M3ofdHYQTFQc0eDBYwPdXg8yVva2/AOPujbHql7DG5gNqaXImvk6sl7ZxzG+aNBoRqTYvAbvb6ovFJqYuoroj/HQxcA/56nR"
        "AyquArq9wYXJbG0jLP4qP5zYBtvgNxZ4zbnjYPUleA6FeW33ESCvpv5R/CyRs8aMuLNRkuEjIE8FiAv/V99L/Or3e4e/AvCoG3i3"
        "EuvaKPeTjXE/2Qj3U4lvJbKVF4KbrdIt26QKBDl4guQ2mm3CPNZp+/02wDqEJn3f7qr2/b+dHfZLjLVlCoJkKXLMQKvt2qZGaJXO"
        "g0yrL27G3prJoSWC06xbnnQTc6K+rNQzPebSSogfioMro39tG4/5Fm8mYgT4xh1Yg11K38auJzzlG2iCntLgapqjKdwDHQbz2cNe"
        "IiG7DQ3KNL7lJaTzXtcviOAKR6/6qIlB7ALxXJQ8Yy8a39S86rz2mD0A6miUsKQEIVWyUJG23m59LK0XCQJlwpOwev4WQq1O+H+8"
        "eEnvrV2sWwp5t9DrvjnsH2/FH6Y33VgmRVEXSIIisNE1h6q6CR7aqWeLLXVOUvlIQvt7mfCGjzjJy5b+3M3F+FKD6n2ULhO8+pCf"
        "vynrq+sv9sboQIU7kRfxSV4Slp/SbbjOQXwTYaHweP38ebwHuQnoewhVn3gMP5IKRS4KbvXnhdJ//qTPAHuNsRLuT3qNdUkRjUcX"
        "SowHvAlr/YPez931ev9zesx9tx+NEX1soidUq43flG1bBWJNyYwsyMfjQYodXAd98L///BcAQhARVrCS2QRRNr/xsiQMctf5++2z"
        "kWMocuKFIrqCuu9H9j3pU3Z7Jx+/OadOrzX28nyt+/uwLR3zcBKn2MnvHnSwq59BlK3QhF2MV9uT6l9WmMZGt3Es8K7CBacs26WA"
        "ifKxyPzRpQsr1dFjy4uIZy8BpGCQqbGv7yN79pJEV3QWaKNmKWxKSrNf8fLVS/sVXhMMaCb1yJPZ5ltevOWztUpHzizWgOpo8vHb"
        "8/u/4IAZvJjB9YzvKmcUNxFFx1F/hkLeWXz4WnE9gVNhK7oSQD1VmNmrPfZsB0s7bVPfr9vUxiWG1N/35+VHG9vfOZRXNwVfqlGK"
        "KlB+Nvn4w3nlXZVphhR1pObRJaRG1S8xeyTkdN61u2/9Mo03KOIDtjtuDzrvALFSS0md56r59A6Pc1VXDSV1anL8u3PsxclGXF33"
        "4VQTjgh+OC+acR4hNAzZX+zJqhB+D+2PX7BXdEp3Xc+fu84PGJqPdp7tAtedd28tNp2/EBsdvNBSXp+K3+juscU4ra97XrL+k4kR"
        "zhwzKlqalVJZEGnkCRWlGouLMZ26ilxLH6IzWW1JHKhy1z1RZpubFHk5kswevA7hM9P/oLbCL2eHGnV44jaJ0/wCfCKIBPVUrwPO"
        "ql/r4xw+dtlQtBk9z1uLlOUXwVSbyfKwpe/CtSMlM+MSc4BP5p1JeVtCpmTYtfui9vQOZTTQnUfdNRvc2QWlwVPb4qlt8sQtnvhf"
        "5Ik/wpO+57XvYNDb9td6eZsXLA98vSMRo+HikGhs3y58Gt9YTq1Onx34nf4v1Jo66x74fd2gvg/ztrsH7IPfP3xz6B8MTTZth39N"
        "Di+dvXfkPFB6PwjJf47TGTrrrGyxb4hcNMg3ZcZXlUI3dCRYx9bUrS+7Trpvb2D3/wFJ+el9"
    ),
    "css": (
        "eNqtWW2L4zYQ/r6/QnQ52CtxTpbfEzh6FAqF0pbeh34opciSnLjrWMF2NrtX+t878lsk2c6+XO+4ZeN4RqOZR888o7u5+fAt+oM2"
        "h7+YPBzyus5lmZe7vx78P9Hn01FUD3ktK1QJLup8V27QXlAuqhUq6QOqaF6skGGIzvkXWvEVOtDyRAv07YebNa/oWVTOQYJhif6B"
        "V3iz36BDXt5FMT4+rpCL8bv3W/Tvzbp+8B21BLzG8/pY0KcNygrxuEV/n+omz54cJstGlM0G1UfKhJOK5ixEuUW0gPicvBGHeoMY"
        "vCGqLdrR4wa55Aj2R8o5BNh9RK4PP2L1PKXsflfJU8k3qMhLQStnV1Geg4e7BHOxW6Fql9I7N1iRaOWHq3USvR+euSs3WXle++yy"
        "gSZvCjHdwZUIsYoEEuL0ucGWrxS8MVnIaoNus4yTiG5RBolw6vyLAHtvHSgPhWjAqaMy0261e9p7KuROXrLv+eqrvch3+2b4lMoK"
        "SuSo3Z/qIapr+XG9oE3QbRYkAqfwi8h8+INC/A4+RMyjgkNeXpKISX2HL/R9thVTTjaolKUY91af9AzFlOI0NC1xl4sDrXaQ5kZC"
        "1ltYnPcQR5sxoXyeK3rcIvkgqqyQZ4B7zrlCVyMeG+fyWBRFfqzz2ghADyFKM5z6syHYRcIG8J1KVeQ14Blz4qjgN6jbwiSd7Rui"
        "5ONqbA9bmC408dQuEhpHCHfn53mAvPYA9QhMZdPIA6QMFqllkXN0S3wvCogRPMSu0rtBEcZtLB9c9M33sgQLWn8DFCRL2RZWizwY"
        "j72J9SRJLk/NhZmX+tzc5q3ruYxE27HcCU89FhvRreU9BGhY4cyjJB7XHozdLKZBup1gR3eWtpRoePO4G7jJxBv1vK3GFQlNqOnq"
        "TFsWtnwRgdnEFyNx6rLthHoGbqLpiwHkGwCKL+hZrnjo+X5gJR6nLlER6RGkJ7CdbMkuURozLshciZuKloCTCgCrhRjaIQ5QaeHD"
        "TlWt3B5lPmUptzvo7aNzz7AhxnNRb/aKVDalbO42kEeaFkCYaitmIUjmR2E452A92fkiSbs8yngIv/iZH4rgvV7XbNZ3Idm9UMCT"
        "iqwaKPHaCy+bh6gdWgAhisn5wG5EyGWB0I/8OFVrtIuAR63v9QsrfWDAaVfl4Ff9dID24BkQNTg8HUrVnLJK/dM5UPMDblrGblkT"
        "UiKyxo7QdSkJ50/8ADyrHVoyAiuAtM9sFpiAY+6E8LwSrAHVtEHdpvSDom8l7Xlu7PX6kiwTJAtMA8ByadkMrQeg4Qw93117piFA"
        "ad2IupnCz8VpErvPaIGw4/pbzAkl/qo9q9RlLas/OvWectU5cftXZbv3GkyDOFaST4PoNMYLgyCMEBwr0FPXx3Q5iM6rFgQD+Trh"
        "EuKmikv+D7C8BguRhoU2ro+oPh1AwzwpqWGjrMhrKHjzVAhLHfH88DJ1ZOHj0oNa5fgiksFBEoaJ+oXEPosuojgvlY3CpbXjSp6v"
        "yZtwpFIz1oXW2y+Tl8dTc1G79NTIkX0gR2JR+SyVQmcYZT811xjtjeBRNAVa/PK95/lhwF4BLi3ANZdtujXfV8/zLRZu5nLTRwYT"
        "3oKPTulbPgiB3Yamj/RUPy34yNI0I775+kzP0U6nesUpZQ+jAed9lUmozzTdJyt1AX5nlycl1ONTRv3qmaXXpWraXFClk2pZW7Ra"
        "alezIU4cEEHITLmuORmKNtf4W5NU8qcxua49k77mwIQWHsep2JBFkZJF+ukm5ukWgeCZVX6QCexZPouv8lkl6lOhNTpD240HC+gX"
        "JQP9KF2nRoy1HzxTz875s/rfYAJ7BkhY5rHQdvnsFGD4tCaB1NeGCiBdxYD6ONwWrK+1upAx32328PpR1nlX6rqhTc7Mo2To6KFr"
        "nTQ98ZLGmdhzwhtQZ9NapJ0TFVBfmvkpzDTmxCfYMHaUIH2dTF2HnVjt29Al0FlSsddadzx+ZYGhu1kxDj1w/l6J7l4utitxFLS5"
        "Iyu13Ht9Bx2AumnJcD7BPuBUZXIOCQSQwLfXz2I4DO6vQYPeE9lesPtXNv3AtldnYaHzx5OCtq7hoFSNNR4aG1M3EtFMp4qmSO5T"
        "2AcEZLAT4x1IDL0medEViNIXs63RvlvTycHVMtEuvP710+fPSwS3cJPRGf7w6cefllhs4d6iM/z9028/24Y+9SIcL95QdIY//vzD"
        "L5N2GpJYb/uxYIHWDLP88Zkr16ULxd7BvdBEz5DCke0FYWrxviYa/74V3f11+6QeHfe9fW4Z7srthfbe2D26ccoYhOfyZTlxasHQ"
        "3te8tFeKuEvDCCDOvYxZCuH6tZGd2+EVz15/WcTHOrMFHbPN3O9Y6iK4hM0D4WXudLmP42w+I16xIV7xm8RrAolXKNbvRVWwS6Tw"
        "VSJ3iR/a7bYX8mNp28qqnx42ZrdMxAwbhqVshCVMJv9Nc0tS4rt4eW4SmMYYT/LnTzpKYqJWkITOcLUtI1s9+t1B8JyiuwN9HLpr"
        "pKqmbu+M+6zlxg1u0ERXPHff1Zv0/fu6839v/gMN0BH+"
    ),
    "commissioning_ts": (
        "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"
        "TwMxCNdpInyR+VbZ0fj3Tv8HX2OyEw=="
    ),
    "commissioning_tsx": (
        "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"
        "VkP7Jcx0shHDOsgg4ohGyqyYXpFJXhSZ5IWSMwbP5CxT+/XZxD2vm2XyctZbGeaFU+ycTqLihXz3xykv7sAp3y3K/Wg+iegWApHH"
        "05cHZgmoHXWIG+P4VN5NrcRVDcAU3RLRv1ueQTL44B8pi5SD9f8uk0R7Ejz2hP9K9YYyHSDmWLXmEFgg4wNX0aF+c45JBNUyD37g"
        "U0x3TFIe3Fpq6C7kKVXwDEoVPPIESX75wseBVbjjLNrJo1ODUsEOPC7LppXCT1jSM3CHmxail8t7IpyRpvzl+YeddwdGjInnaMaS"
        "znfHO3uues5lTuQqtZ2SNlxmZqiEE75NxgEmeWRU8MmT2vzrZiyEXLfB7xc1LnRt2H//qv/Anm//7vNp+0MbXNuE/+skxEOAVddN"
        "WOU8XM5oeZRlUTWxH1yhNA4cm3tJFaGxYVxVct3Wjhq2gacbY1DwoKhTiwkdBXavStFgym0yX3skMCJaFcXcIJmiXsSvM3ZycCTs"
        "SzphngoT43SXPXtmZjWlkyydXn1XkNu11ZcHFXzbWqHyqwD9qgW+FjUX5AEfFEJuVirCWTnIk+LJsPFgF9n3OOpItHl63bViUaF1"
        "BuUhjLVGA+JtLIc2KeSJEidFRMa9QJYpihikjUGaerVYmWfuXZvfqcLJ5odbCpFXw7Mo3bkLoiVywZrldAVEJ97jFz7ew7kcn+J8"
        "m7g7gDpjCcIFmEIxuEOBGCIV5yWIln6UpbW7oOiUBhVVfOWR76tsu8h2q2CU6VpDeRgEEABeYJofJWka/qcoGswLC2XF1xvHsJpU"
        "rlNgxb3hvFkFR7UO0i2g3qJbqpx0KVIG2NfvNtl4kvbJwMNV/fJvf6IlfXGxeaHmtHClYKOxsNLnXn5wgsOdo/cYg915/etPt/SK"
        "RCmnZ+qaRLokUdxZKC7XLF9xaF1waF9vyL70bsE7Xys4yq+qK99T90r6Q3e/T7B8zV+cCSiPYvvyQ3ErR36KkUc8EfdzyQ218Mo7"
        "unoNRVp+cty6607ea3f7NVPoKan71Ihw8gFKkff6BhuNISWTjMvZvdGaseclKcf6Yip16AjHLc+o+w0nUWx3wyeyLX7Mm3b9aHBE"
        "SUazeQgLDrMJcudnun9CdFWN8+5yZc3yYvM2clRzBnVbkr7B5IFh9knaemN1W/P3kpSB0LdDXUcL1rLPLuJElLwpzU0nSs+pgSyR"
        "AwMOb2T28PyEvqoHy+ku7ZGNjENaN+4RIAbJOdE+mj++KRyVpZs3xHaoWfcgUNQk8q/CSx/UGZji4bgbgzG6XZ8mYcY7YGV4xdv2"
        "5YNaATdVuaFg+hCgl2pFj8g81V9p3bnjnPSqcOtrAfGWrIhP2Wv46H1cBOonzDVivrkpssyNkWxQ1VfVyPPQMFwQ9yYjvDqiB3TK"
        "eHvI8ZtX9ZWx4Nf7CcdDu+9P38lGx91/4b0MvnsIk25nLOv80UwAQ2GWeha/i6f6Col165q+9Uez8uatFbrUR8G5mobOWCkdi0CB"
        "/o8HBlAC4vK9mHgrwt1QPoXm0zCChdXx0JOHl/FXP1N5jnnq+eG0Zt4kKRjkJB6vT8b6Msd1rNGKp2xMj8mqIoDWsKIQRChT0VzD"
        "Sivf4TGta3oRy3rmH4sosKrRtjeMU332fFq/gOdp/pXgMM9q3+2M8ioxnG7L0rHyb1oUvLlFVzAb9gtZaMC3MoAGSNRqhtKodP/+"
        "jbjiH0QduI+ThOcSCu2ldUYHzXDH+pdmYe4aw4IjeG6dQ9ZPRY5Hf72MSQ6aNbt4DiQPU+diL6S6PhC7QyXnsBG8H1LUKgzEIQWM"
        "fNfv8ainUbzmsMcFBZbWsaFR4I48K6Q7z34zRke/ldIQ55LEdKt5WbetoVBHfk8rWXieG9fzx7/k6zGK4FdYVTEciObT8gvHsUX5"
        "LzrIVRY8qRUCzreeNNFoQVU6h40KCjVXXwvi/ysPqpTCvKUTiiDMv3ZUElnz1gmJ9AY788Ei8VN2srfv5CubBjXHX8VYgGHnzQri"
        "rzdZE/Q3W0rhqfvm4dEtxz4FuWW3dNJdcFO9bsFFpkMEjFOHe0onovDYAkdT+bHtVi445JlHjFMJumO96zC3Ky7cf9rS3WDFTx0h"
        "1rROJzkE0Jmqqpw5MhbSRZqgkZNZR+vgZdXhU6trJSfdml72t1vsiaulXD2Ovu2oe11S2ZnjAPrK46qZuk1qQZkj8BiIoi+cBtBV"
        "aYk7ImZyWSr+Lf6mQSanXTx5GQOuYjmgzTJphMDg+0pLNnT+BQR3usgEYL4o6OD++wX/B16FE8c="
    ),
    "host_router": (
        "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"
        "pALce2ppW/8H222MRg=="
    ),
}


def payload(name: str) -> str:
    return zlib.decompress(base64.b64decode(PAYLOADS[name])).decode("utf-8")


class PatchError(Exception):
    pass


# --------------------------------------------------------------------------- file helpers
def read_norm(p: Path):
    raw = p.read_bytes().decode("utf-8")
    crlf = "\r\n" in raw
    return raw.replace("\r\n", "\n"), crlf


def write_norm(p: Path, text: str, crlf: bool):
    p.parent.mkdir(parents=True, exist_ok=True)
    if crlf:
        text = text.replace("\n", "\r\n")
    p.write_bytes(text.encode("utf-8"))


def replace_once(text: str, old: str, new: str, label: str) -> str:
    n = text.count(old)
    if n != 1:
        raise PatchError(f"{label}: anchor found {n} times (expected exactly 1)")
    return text.replace(old, new, 1)


def between(text: str, start: str, end: str, label: str, start_back_to: str = "") -> tuple:
    a = text.find(start)
    if a < 0 or text.count(start) != 1:
        raise PatchError(f"{label}: start anchor not unique/found")
    b = text.find(end, a)
    if b < 0:
        raise PatchError(f"{label}: end anchor not found")
    if start_back_to:
        pass
    return a, b


# --------------------------------------------------------------------------- ATM edits
def edit_engine(t: str) -> str:
    t = replace_once(
        t,
        "import { EmvCardKernel } from './emvKernel';\n",
        "import { EmvCardKernel } from './emvKernel';\n"
        "import type { HostProfile, LoadedKey, StepResult, TestKeysResult, VerifyRow } from './commissioning'; // [atm_commissioning_v4]\n",
        "engine import",
    )
    t = replace_once(t, "  factoryReset() {\n", payload("engine_block") + "  factoryReset() {\n", "engine block")

    # ---- Lab Quick Sync: never mark fallback keys as valid "HOST TAG" ----
    t = replace_once(
        t,
        "      const tmkClear = term.keys?.TMK?.clear_hex || this.state.keys.TMK.clear;\n"
        "      const tpkClear = term.keys?.TPK?.clear_hex || this.state.keys.TPK.clear;\n"
        "      const takClear = term.keys?.TAK?.clear_hex || this.state.keys.TAK.clear;\n"
        "\n"
        "      this.host.state.tmk = tmkClear;\n"
        "      this.host.state.tpk = tpkClear;\n"
        "      this.host.state.tak = takClear;\n",
        "      // [atm_commissioning_v4] /sync is metadata only for HSM-held keys. Never fall back to old/default\n"
        "      // keys and call them 'HOST TAG': ask the TEST-mode endpoint and re-verify every KCV.\n"
        "      const tk = await this.fetchTestKeys(targetUrl, cleanId);\n"
        "      const keysLoaded = tk.ok;\n"
        "      if (tk.ok) {\n"
        "        this.host.state.tmk = tk.keys.TMK.clear;\n"
        "        this.host.state.tpk = tk.keys.TPK.clear;\n"
        "        this.host.state.tak = tk.keys.TAK.clear;\n"
        "      }\n",
        "sync keys head",
    )
    t = replace_once(
        t,
        "        mode: (term.terminal_status === 'OUT_OF_SERVICE' || term.terminal_status === 'SUPERVISOR') ? term.terminal_status : 'IN_SERVICE',\n",
        "        mode: !keysLoaded ? 'SUPERVISOR' : (term.terminal_status === 'OUT_OF_SERVICE' || term.terminal_status === 'SUPERVISOR') ? term.terminal_status : 'IN_SERVICE',\n",
        "sync mode",
    )
    t = replace_once(
        t,
        "        keys: {\n"
        "          TMK: { name: 'TMK', clear: tmkClear, kcv: term.keys?.TMK?.kvc || kcv(tmkClear), valid: true, method: `HOST TAG (${term.tmk_key_id})`, updated: t },\n"
        "          TPK: { name: 'TPK', clear: tpkClear, kcv: term.keys?.TPK?.kvc || kcv(tpkClear), valid: true, method: `HOST TAG (${term.tpk_key_id})`, updated: t },\n"
        "          TAK: { name: 'TAK', clear: takClear, kcv: term.keys?.TAK?.kvc || kcv(takClear), valid: true, method: `HOST TAG (${term.tak_key_id})`, updated: t },\n"
        "        },\n"
        "        tek: term.keys?.TEK?.clear_hex ? { clear: term.keys.TEK.clear_hex, kcv: term.keys.TEK.kvc || kcv(term.keys.TEK.clear_hex) } : null,\n",
        "        keys: tk.ok\n"
        "          ? {\n"
        "              TMK: { name: 'TMK', clear: tk.keys.TMK.clear, kcv: tk.keys.TMK.kcv, valid: true, method: `TEST MODE · HOST-TAGGED (${tk.keys.TMK.id || term.tmk_key_id})`, updated: t },\n"
        "              TPK: { name: 'TPK', clear: tk.keys.TPK.clear, kcv: tk.keys.TPK.kcv, valid: true, method: `TEST MODE · HOST-TAGGED (${tk.keys.TPK.id || term.tpk_key_id})`, updated: t },\n"
        "              TAK: { name: 'TAK', clear: tk.keys.TAK.clear, kcv: tk.keys.TAK.kcv, valid: true, method: `TEST MODE · HOST-TAGGED (${tk.keys.TAK.id || term.tak_key_id})`, updated: t },\n"
        "            }\n"
        "          : this.state.keys,\n"
        "        tek: tk.ok ? (tk.tek ? { clear: tk.tek.clear, kcv: tk.tek.kcv } : null) : this.state.tek,\n",
        "sync keys block",
    )
    t = replace_once(
        t,
        "      return {\n"
        "        ok: true,\n"
        "        message: `LIVE! Synced ATM '${term.atm_id}' (LUNO ${term.luno}) under ${term.institution_name} (${term.location}, ${term.city}) · Cassettes: ${mappedCassettes.map((c) => `${c.denom}x${c.count}`).join(', ')} · TMK KCV: ${term.keys?.TMK?.kvc}`\n"
        "      };\n",
        "      if (!tk.ok) {\n"
        "        this.log('ERR', `QUICK SYNC: KEYS NOT LOADED - ${tk.error}`);\n"
        "        sound.error();\n"
        "        return {\n"
        "          ok: false,\n"
        "          message: `Metadata, cassettes and cards synced for '${term.atm_id}', but the KEYS were NOT loaded (ATM stays in SUPERVISOR): ${tk.error}`\n"
        "        };\n"
        "      }\n"
        "      return {\n"
        "        ok: true,\n"
        "        message: `LIVE! Synced ATM '${term.atm_id}' (LUNO ${term.luno}) under ${term.institution_name} (${term.location}, ${term.city}) · Cassettes: ${mappedCassettes.map((c) => `${c.denom}x${c.count}`).join(', ')} · Keys: TMK ${tk.keys.TMK.kcv} / TPK ${tk.keys.TPK.kcv} / TAK ${tk.keys.TAK.kcv} (verified)`\n"
        "      };\n",
        "sync message",
    )
    return t


HOST_BTN_START = "{/* [atm_commissioning_v3] Production Commissioning Entry Point */}"
HOST_BTN_END = "Lab Quick Sync (Skip Ceremony)\n              </button>"

NEW_HOST_BTNS = """{/* [atm_commissioning_v4] Commissioning entry point */}
              <button
                className="btn"
                onClick={() => {
                  engine.setHost('HTTP', url, atmIdInput);
                  keepAlive.configure({ hostUrl: url });
                  setHostMode('HTTP');
                  setTab('KEYS');
                }}
              >
                Open Commissioning (TEST / PRODUCTION) →
              </button>
              <button
                className="btn ghost"
                disabled={syncing}
                title="Lab quick sync: loads the keys tagged on the Host (TEST mode), cassettes and wallet cards. Refuses to mark keys valid unless every KCV is proven."
                onClick={async () => {
                  setSyncing(true);
                  const res = await engine.syncFromHost(atmIdInput, url);
                  setHostMode('HTTP');
                  setSyncing(false);
                  showFeedback(res.ok, res.message);
                }}
              >
                Lab Quick Sync (TEST keys)
              </button>"""

NEW_HEADER = """{/* [atm_commissioning_v4] Supervisor header, status chips and navigation */}
      <div className="sv4-head">
        <div className="sv4-title">
          <div className="sv4-logo">⚙</div>
          <div style={{ minWidth: 0 }}>
            <b>SUPERVISOR · VDM CONSOLE</b>
            <div className="sv4-sub">
              {st.bankName} · ATM <b>{st.atmId}</b> · LUNO {st.luno} · Safe {bdt(safeCash)}
            </div>
          </div>
        </div>
        <div className="sv4-head-right">
          <span
            className="pill"
            style={{ background: roleMeta.color + '24', color: roleMeta.color, border: `1px solid ${roleMeta.color}55` }}
          >
            {session.username} · {roleMeta.label}
          </span>
          {st.mode !== 'IN_SERVICE' && canToggleMode && (
            <button
              className="btn sm"
              style={{ background: '#16a34a' }}
              onClick={() => {
                const ok = engine.setMode('IN_SERVICE');
                if (ok && onClose) onClose();
              }}
            >
              Go In-Service
            </button>
          )}
          <button
            className="btn sm ghost"
            title="Lock Supervisor Console"
            onClick={() => {
              authStore.logout();
              onLock?.();
            }}
          >
            🔒 Lock
          </button>
          {onClose && (
            <button className="btn sm warn" onClick={onClose}>
              ✕
            </button>
          )}
        </div>
      </div>
      <div className="sv4-chips">
        <span className={`sv4-chip ${st.hostMode === 'HTTP' && st.hostOnline ? 'ok' : 'warn'}`}>HOST {st.hostMode}{st.hostOnline ? '' : ' · OFFLINE'}</span>
        <span className={`sv4-chip ${st.keys.TMK.valid ? 'ok' : 'bad'}`}>TMK {st.keys.TMK.valid ? st.keys.TMK.kcv : 'NOT LOADED'}</span>
        <span className={`sv4-chip ${st.keys.TPK.valid ? 'ok' : 'bad'}`}>TPK {st.keys.TPK.valid ? st.keys.TPK.kcv : 'NOT LOADED'}</span>
        <span className={`sv4-chip ${st.keys.TAK.valid ? 'ok' : 'bad'}`}>TAK {st.keys.TAK.valid ? st.keys.TAK.kcv : 'NOT LOADED'}</span>
        <span className={`sv4-chip ${st.mode === 'IN_SERVICE' ? 'ok' : st.mode === 'SUPERVISOR' ? 'warn' : 'bad'}`}>{st.mode.replace(/_/g, ' ')}</span>
      </div>
      <div className="sv4-tabs">
        {TABS.map((t) => {
          const allowed = session.perms.includes(t.perm);
          return (
            <button
              key={t.id}
              className={`${tab === t.id ? 'on' : ''} ${allowed ? '' : 'locked'}`}
              disabled={!allowed}
              title={allowed ? t.label : `Locked — requires ${t.perm} permission`}
              onClick={() => allowed && setTab(t.id)}
            >
              {allowed ? t.label : `🔒 ${t.label}`}
            </button>
          );
        })}
      </div>

      """

NEW_KEYS_TAB = """{tab === 'KEYS' && session.perms.includes('KEYS') && (
        <Commissioning
          engine={engine}
          url={url}
          atmId={atmIdInput}
          canRevealKeys={canRevealKeys}
          canToggleMode={canToggleMode}
          showFeedback={showFeedback}
          onGoLive={() => onClose?.()}
        />
      )}

      {tab === 'MANUAL' && session.perms.includes('KEYS') && <CommissioningManual engine={engine} url={url} atmId={atmIdInput} />}

"""

NEW_TABS = """const TABS: { id: SupTab; perm: PermKey; label: string }[] = [
  { id: 'HOST', perm: 'HOST', label: '1. Host Link' },
  { id: 'KEYS', perm: 'KEYS', label: '2. Commissioning' },
  { id: 'MANUAL', perm: 'KEYS', label: '3. Manual' },
  { id: 'CASSETTES', perm: 'CASSETTES', label: '4. Cassettes' },
  { id: 'FAULTS', perm: 'FAULTS', label: '5. Faults / Mode' },
  { id: 'JOURNAL', perm: 'JOURNAL', label: '6. EJ Journal' },
  { id: 'CASHLOG', perm: 'CASHLOG', label: '7. Cash Log' },
  { id: 'TRACE', perm: 'TRACE', label: '8. NDC Trace' },
  { id: 'EMV', perm: 'EMV', label: '9. EMV / DE 55' },
  { id: 'USERS', perm: 'USERS', label: '10. Users & Access' }
];"""


def edit_supervisor(t: str) -> str:
    t = replace_once(
        t,
        "import { keepAlive, useKeepAlive } from '../atm/keepalive';\n",
        "import { keepAlive, useKeepAlive } from '../atm/keepalive';\n"
        "import { Commissioning, CommissioningManual } from './Commissioning'; // [atm_commissioning_v4]\n",
        "sup import",
    )
    t = replace_once(
        t,
        "export type SupTab = 'HOST' | 'KEYS' | 'CASSETTES'",
        "export type SupTab = 'HOST' | 'KEYS' | 'MANUAL' | 'CASSETTES'",
        "SupTab",
    )
    a = t.find("const TABS: { id: SupTab; perm: PermKey; label: string }[] = [")
    b = t.find("];", a)
    if a < 0 or b < 0 or t.count("const TABS:") != 1:
        raise PatchError("TABS block not found")
    t = t[:a] + NEW_TABS + t[b + 2:]

    # host tab buttons
    a = t.find(HOST_BTN_START)
    b = t.find(HOST_BTN_END)
    if a < 0 or b < 0 or t.count(HOST_BTN_START) != 1:
        raise PatchError("Host tab button block not found")
    t = t[:a] + NEW_HOST_BTNS + t[b + len(HOST_BTN_END):]

    # header + tabs
    a = t.find("{/* Top Supervisor Header */}")
    b = t.find("{msg && (", a)
    if a < 0 or b < 0 or t.count("{/* Top Supervisor Header */}") != 1:
        raise PatchError("Supervisor header block not found")
    t = t[:a] + NEW_HEADER + t[b:]

    # keys tab -> Commissioning + Manual
    a = t.find("{tab === 'KEYS' && session.perms.includes('KEYS') && (")
    c = t.find("TAB 3: CASSETTES")
    if a < 0 or c < 0 or t.count("{tab === 'KEYS' && session.perms.includes('KEYS') && (") != 1:
        raise PatchError("KEYS tab block not found")
    b = t.rfind("      {/* ====", a, c)
    if b < 0:
        raise PatchError("TAB 3 divider not found")
    t = t[:a] + NEW_KEYS_TAB + t[b:]
    return t


def build_plan(atm: Path, host: Path, skip_atm: bool, skip_host: bool):
    """returns list of (root, relpath, kind, newtext) ; kind = 'new' | 'edit'"""
    plan = []
    if not skip_atm:
        fe = atm / "frontend" / "src"
        for rel, fn in (
            ("frontend/src/atm/engine.ts", edit_engine),
            ("frontend/src/ui/Supervisor.tsx", edit_supervisor),
        ):
            p = atm / rel
            if not p.exists():
                raise PatchError(f"missing ATM file: {p}")
            text, crlf = read_norm(p)
            if MARK in text:
                plan.append((atm, rel, "skip", None, crlf))
                continue
            plan.append((atm, rel, "edit", fn(text), crlf))
        css = atm / "frontend/src/index.css"
        if not css.exists():
            raise PatchError(f"missing ATM file: {css}")
        text, crlf = read_norm(css)
        if MARK in text:
            plan.append((atm, "frontend/src/index.css", "skip", None, crlf))
        else:
            plan.append((atm, "frontend/src/index.css", "edit", text.rstrip("\n") + "\n" + payload("css"), crlf))
        for rel, key in (("frontend/src/atm/commissioning.ts", "commissioning_ts"), ("frontend/src/ui/Commissioning.tsx", "commissioning_tsx")):
            plan.append((atm, rel, "new", payload(key), False))
    if not skip_host:
        main = host / "backend/app/main.py"
        if not main.exists():
            raise PatchError(f"missing Host file: {main}")
        text, crlf = read_norm(main)
        if MARK in text:
            plan.append((host, "backend/app/main.py", "skip", None, crlf))
        else:
            text = replace_once(
                text,
                "app.include_router(atm_ndc_router)\n",
                "app.include_router(atm_ndc_router)\n"
                "# [atm_commissioning_v4] TEST/PRODUCTION ATM key commissioning endpoints\n"
                "from app.routers.atm_commissioning_router import router as atm_commissioning_router\n"
                "app.include_router(atm_commissioning_router)\n",
                "host main include",
            )
            plan.append((host, "backend/app/main.py", "edit", text, crlf))
        plan.append((host, "backend/app/routers/atm_commissioning_router.py", "new", payload("host_router"), False))
    return plan


def do_apply(plan, dry):
    todo = []
    for root, rel, kind, text, crlf in plan:
        dest = root / rel
        if kind == "new" and dest.exists():
            cur, _ = read_norm(dest)
            if cur == text:
                kind = "skip"
        print(f"  [{kind.upper():4}] {root.name}/{rel}")
        if kind != "skip":
            todo.append((root, rel, kind, text, crlf))
    if dry:
        print("\nDRY RUN OK - nothing written.")
        return
    if not todo:
        print("\nNothing to do - patch already applied.")
        return
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    new_entries = []
    for root, rel, kind, text, crlf in todo:
        dest = root / rel
        entry = {"root": str(root), "rel": rel, "kind": kind, "backup": None}
        if dest.exists():
            bk = root / BACKUP_DIR / stamp / rel
            bk.parent.mkdir(parents=True, exist_ok=True)
            bk.write_bytes(dest.read_bytes())
            entry["backup"] = str(bk)
        write_norm(dest, text, crlf)
        new_entries.append(entry)
    for r in {e["root"] for e in new_entries}:
        mf = Path(r) / MANIFEST
        old = json.loads(mf.read_text(encoding="utf-8"))["entries"] if mf.exists() else []
        mf.write_text(
            json.dumps({"entries": old + [e for e in new_entries if e["root"] == r]}, indent=2), encoding="utf-8"
        )
    print(f"\nAPPLIED {len(new_entries)} file(s). Roll back with --rollback.")


def do_rollback(roots):
    done = 0
    for root in roots:
        mf = root / MANIFEST
        if not mf.exists():
            print(f"  no manifest in {root}")
            continue
        m = json.loads(mf.read_text(encoding="utf-8"))
        for e in reversed(m["entries"]):
            dest = Path(e["root"]) / e["rel"]
            if e.get("backup") and Path(e["backup"]).exists():
                dest.write_bytes(Path(e["backup"]).read_bytes())
                print(f"  restored {e['rel']}")
            elif e["kind"] == "new" and dest.exists():
                dest.unlink()
                print(f"  removed  {e['rel']}")
            done += 1
        mf.unlink()
    print(f"\nROLLED BACK {done} file(s).")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--atm-root", default=str(DEFAULT_ATM_ROOT))
    ap.add_argument("--host-root", default=str(DEFAULT_HOST_ROOT))
    ap.add_argument("--skip-atm", action="store_true")
    ap.add_argument("--skip-host", action="store_true")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--dry-run", action="store_true")
    g.add_argument("--apply", action="store_true")
    g.add_argument("--rollback", action="store_true")
    a = ap.parse_args()
    atm, host = Path(a.atm_root), Path(a.host_root)
    try:
        if a.rollback:
            do_rollback([r for r, s in ((atm, a.skip_atm), (host, a.skip_host)) if not s])
            return 0
        plan = build_plan(atm, host, a.skip_atm, a.skip_host)
        do_apply(plan, dry=a.dry_run)
        return 0
    except PatchError as e:
        print(f"PATCH ABORTED (nothing written): {e}")
        return 2


if __name__ == "__main__":
    sys.exit(main())
