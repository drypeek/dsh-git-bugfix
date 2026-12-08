"""Generate the small xlsx fixture used by the parser tests."""

import datetime
import os

from openpyxl import Workbook

HERE = os.path.dirname(os.path.abspath(__file__))
TARGET = os.path.join(HERE, "fixtures", "bugs.xlsx")
os.makedirs(os.path.dirname(TARGET), exist_ok=True)

headers = [
    "缺陷分析",
    "Bug序号",
    "缺陷概述",
    "登记时间",
    "问题标签",
    "注释信息",
    "缺陷链接",
]

rows = [
    [
        "常规缺陷",
        1003,
        "示例模块>价格计算>折扣商品总价计算结果偏差，请确认",
        datetime.date(2026, 10, 20),
        "",
        "",
        "https://oa.example.com/bug/1",
    ],
    [
        "常规缺陷",
        1002,
        "示例模块>弹窗提示>关闭未保存表单时，未给出强提醒 & 提示",
        datetime.date(2026, 10, 21),
        "提示",
        "李四 2026-10-21 补充复现步骤;",
        "https://oa.example.com/bug/2",
    ],
    [
        "常规缺陷",
        1001,
        "【示例】示例模块>列表页>批量操作>使用批量撤销功能后，状态恢复异常",
        datetime.date(2026, 9, 14),
        "",
        "",
        "https://oa.example.com/bug/3",
    ],
]

workbook = Workbook()
sheet = workbook.active
sheet.title = "项目缺陷列表"
sheet.append(headers)
for row in rows:
    sheet.append(row)
workbook.save(TARGET)
print(TARGET)
