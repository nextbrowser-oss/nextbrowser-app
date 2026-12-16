const labels = {
  Tree: "Дерево", "No items": "Нет элементов", Filters: "Фильтры",
  "Reset filters": "Сбросить фильтры", "Remove tag": "Убрать тег",
  "+ tag": "+ тег", Yes: "Да", No: "Нет"
};
export const translate = key => labels[key] ?? key;
