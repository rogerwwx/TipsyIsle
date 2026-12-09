use super::*;

fn run(indexes: &Indexes, owner: &str, collection: &str, mut action: Value) -> Result<Value> {
    action["owner"] = json!(owner);
    action["collection"] = json!(collection);
    indexes.run(
        serde_json::from_value(action).unwrap(),
        QueryControl::default(),
    )
}

#[test]
fn 分词排序覆盖删除和重开保持集合隔离() {
    let temp = tempfile::tempdir().unwrap();
    let indexes = Indexes::new(temp.path().into());
    let put = |id, text| json!({"id":id,"text":text,"value":{"来源":id}});
    let query = |text| json!({"kind":"search","text":text,"limit":1});
    run(
        &indexes,
        "甲",
        "剧情",
        json!({"kind":"put","documents":[put("b","月光 钥匙"), put("a","月光 钥匙")]}),
    )
    .unwrap();
    run(
        &indexes,
        "甲",
        "其他",
        json!({"kind":"put","documents":[put("c","月光 月光 月光")]}),
    )
    .unwrap();
    run(
        &indexes,
        "乙",
        "剧情",
        json!({"kind":"put","documents":[put("d","月光 月光 月光")]}),
    )
    .unwrap();
    for reopened in [false, true] {
        let verify = |db: &Indexes| {
            let hits = run(db, "甲", "剧情", query("月光")).unwrap();
            assert_eq!(hits.as_array().unwrap().len(), 1);
            assert_eq!(hits[0]["id"], "a");
            assert_eq!(hits[0]["excerpt"], "月光 钥匙");
            assert_eq!(hits[0]["value"], json!({"来源":"a"}));
            assert!(hits[0]["score"].as_f64().unwrap() > 0.0);
        };
        if !reopened {
            verify(&indexes);
            continue;
        }
        indexes.slots.lock().unwrap().clear();
        verify(&indexes);
    }
    run(
        &indexes,
        "甲",
        "剧情",
        json!({"kind":"put","documents":[put("a","旧剧情"),put("a","另一条路线")]}),
    )
    .unwrap();
    assert_eq!(
        run(&indexes, "甲", "剧情", query("月光")).unwrap()[0]["id"],
        "b"
    );
    run(
        &indexes,
        "甲",
        "剧情",
        json!({"kind":"remove","ids":["b","b","未知"]}),
    )
    .unwrap();
    drop(indexes);
    let db = Indexes::new(temp.path().into());
    assert_eq!(run(&db, "甲", "剧情", query("月光")).unwrap(), json!([]));
    assert_eq!(run(&db, "甲", "剧情", query("路线")).unwrap()[0]["id"], "a");
    assert_eq!(run(&db, "乙", "剧情", query("月光")).unwrap()[0]["id"], "d");
    assert_eq!(run(&db, "甲", "其他", query("月光")).unwrap()[0]["id"], "c");
}

#[test]
fn 拒绝无效批次并保留已提交内容() {
    let temp = tempfile::tempdir().unwrap();
    let db = Indexes::new(temp.path().into());
    let error = run(&db,"甲","memory",json!({"kind":"put","documents":[{"id":"first","text":"钥匙"},{"id":"bad","text":"钥匙","vector":[1]}]})).unwrap_err();
    assert_eq!(error.code, "INVALID_ARGUMENT");
    let search = json!({"kind":"search","text":"钥匙","limit":5});
    assert_eq!(run(&db, "甲", "memory", search.clone()).unwrap(), json!([]));
    run(
        &db,
        "甲",
        "memory",
        json!({"kind":"put","documents":[{"id":"first","text":"蓝色钥匙","value":null}]}),
    )
    .unwrap();
    let result = run(
        &db,
        "甲",
        "memory",
        json!({"kind":"search","text":"钥匙\"\\\n","limit":5}),
    )
    .unwrap();
    assert_eq!(result[0]["id"], "first");
    assert_eq!(result[0].get("value"), Some(&Value::Null));
    let cancelled = QueryControl::default();
    cancelled.cancel();
    assert_eq!(
        db.run(
            Job {
                owner: "甲".into(),
                collection: "memory".into(),
                action: Action::Search {
                    text: "钥匙".into(),
                    limit: 5
                }
            },
            cancelled
        )
        .unwrap_err()
        .code,
        "CANCELLED"
    );
}
