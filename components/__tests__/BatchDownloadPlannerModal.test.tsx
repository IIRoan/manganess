import { fireEvent, render } from '@testing-library/react-native';

import BatchDownloadPlannerModal from '../BatchDownloadPlannerModal';

const chapter = (number: string) => ({
  number,
  title: `Chapter ${number}`,
  url: `/chapter/${number}`,
  date: '',
});
const chapters = ['1', '2', '3', '4', '5'].map(chapter);

const open = (saved: string[] = []) => {
  const onDownloadConfirm = jest.fn();
  const onDeleteConfirm = jest.fn();
  const view = render(
    <BatchDownloadPlannerModal
      visible
      onClose={jest.fn()}
      chapters={chapters}
      downloadedChapters={saved.map(chapter)}
      onDownloadConfirm={onDownloadConfirm}
      onDeleteConfirm={onDeleteConfirm}
    />
  );
  return { ...view, onDownloadConfirm, onDeleteConfirm };
};

describe('BatchDownloadPlannerModal', () => {
  it('says how many chapters it will download, without the saved ones', () => {
    const { getByText, onDownloadConfirm } = open(['1', '2']);
    fireEvent.press(getByText('Download 3 chapters'));
    expect(
      onDownloadConfirm.mock.calls[0][0].map(
        (c: { number: string }) => c.number
      )
    ).toEqual(['3', '4', '5']);
  });

  it('follows the typed range', () => {
    const { getAllByText, getByText, getByPlaceholderText, onDownloadConfirm } =
      open(['2']);
    fireEvent.press(getByText('Range'));
    fireEvent.changeText(getByPlaceholderText('1'), '2');
    fireEvent.changeText(getByPlaceholderText('5'), '2');
    // The tab is called Download too; the button comes last.
    fireEvent.press(getAllByText('Download').at(-1)!);
    expect(getByText('These chapters are already saved')).toBeTruthy();
    expect(onDownloadConfirm).not.toHaveBeenCalled();

    fireEvent.changeText(getByPlaceholderText('5'), '3');
    fireEvent.press(getByText('Download 1 chapter'));
    expect(onDownloadConfirm).toHaveBeenCalledTimes(1);
  });

  it('explains why it cannot download up to the typed chapter', () => {
    const { getAllByText, getByText, getByPlaceholderText, onDownloadConfirm } =
      open(['1', '2']);
    fireEvent.press(getByText('Up to'));
    const field = getByPlaceholderText('5');
    fireEvent.changeText(field, '0');
    fireEvent.press(getAllByText('Download').at(-1)!);
    expect(getByText('Minimum available chapter is 1')).toBeTruthy();
    fireEvent.changeText(field, '2');
    fireEvent.press(getAllByText('Download').at(-1)!);
    expect(getByText('These chapters are already saved')).toBeTruthy();
    expect(onDownloadConfirm).not.toHaveBeenCalled();

    fireEvent.changeText(field, '3');
    fireEvent.press(getByText('Download 1 chapter'));
    expect(onDownloadConfirm).toHaveBeenCalledWith(
      [chapter('3')],
      'Downloading up to chapter 3'
    );
  });

  it('has nothing to download once everything is saved', () => {
    const { getByText } = open(['1', '2', '3', '4', '5']);
    expect(getByText('Every available chapter is already saved.')).toBeTruthy();
  });

  it('removes the ticked chapters', () => {
    const { getByText, getAllByRole, onDeleteConfirm } = open(['1', '2']);
    fireEvent.press(getByText('Manage'));
    fireEvent.press(getAllByRole('checkbox')[1]!);
    fireEvent.press(getByText('Remove 1 chapter'));
    expect(onDeleteConfirm).toHaveBeenCalledWith([chapter('2')]);
  });
});
