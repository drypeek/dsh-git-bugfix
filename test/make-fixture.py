"""Generate the small xlsx fixture used by the parser tests."""

import datetime
import os

from openpyxl import Workbook

HERE = os.path.dirname(os.path.abspath(__file__))
TARGET = os.path.join(HERE, "fixtures", "bugs.xlsx")
os.makedirs(os.path.dirname(TARGET), exist_ok=True)

headers = [
    "缺陷分析",
    "计划名称",
    "测试计划实际结束时间",
    "计划状态",
    "Bug序号",
    "缺陷概述",
    "登记时间",
    "严重程度",
    "问题标签",
    "创建人",
    "修复人",
    "缺陷状态",
    "标准版状态",
    "关联需求名称",
    "重新打开次数",
    "注释信息",
    "缺陷链接",
]

rows = [
    [
        "常规缺陷",
        "示例项目 v1.1 测试计划",
        datetime.date(2026, 11, 12),
        "已完成",
        1003,
        "示例模块>价格计算>折扣商品总价计算结果偏差，请确认",
        datetime.date(2026, 10, 20),
        "一般",
        "",
        "张三",
        "李四",
        "关闭",
        "正常",
        "示例项目 v1.1 测试计划",
        0,
        "",
        "https://oa.example.com/bug/1",
    ],
    [
        "常规缺陷",
        "示例项目 v1.1 测试计划",
        datetime.date(2026, 11, 12),
        "已完成",
        1002,
        "示例模块>弹窗提示>关闭未保存表单时，未给出强提醒 & 提示",
        datetime.date(2026, 10, 21),
        "严重",
        "提示",
        "王五",
        "李四",
        "处理中",
        "正常",
        "示例项目 v1.0 测试计划",
        1,
        "李四 2026-10-21 补充复现步骤;",
        "https://oa.example.com/bug/2",
    ],
    [
        "常规缺陷",
        "示例项目 v1.1 测试计划",
        datetime.date(2026, 11, 12),
        "已完成",
        1001,
        "【示例】示例模块>列表页>批量操作>使用批量撤销功能后，状态恢复异常",
        datetime.date(2026, 9, 14),
        "一般",
        "",
        "赵六",
        "李四",
        "关闭",
        "异常",
        "示例项目 v1.1 测试计划",
        0,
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
